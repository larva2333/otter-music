import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, useRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { useShortListScrollLock } from "./useShortListScrollLock";
import { useMusicStore } from "@/store/music-store";
import type { MusicTrack } from "@/types/music";

vi.mock("@/lib/storage-adapter", () => ({
  idbStorage: {
    getItem: vi.fn(),
    setItem: vi.fn(),
    removeItem: vi.fn(),
  },
}));

const sampleTrack: MusicTrack = {
  id: "track-1",
  name: "Song 1",
  artist: ["Artist 1"],
  album: "Album 1",
  pic_id: "pic-1",
  url_id: "url-1",
  lyric_id: "lyric-1",
  source: "netease",
};

interface HarnessProps {
  scrollRect: DOMRect;
  contentHeight: number;
  itemCount: number;
  active?: boolean;
}

function LockHarness({
  scrollRect,
  contentHeight,
  itemCount,
  active = true,
}: HarnessProps) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  useShortListScrollLock({
    scrollRef,
    contentRef,
    itemCount,
    active,
  });

  return (
    <div
      data-testid="scroll-el"
      ref={(el) => {
        scrollRef.current = el;
        if (el) {
          Object.defineProperty(el, "clientHeight", {
            configurable: true,
            value: scrollRect.height,
          });
          el.getBoundingClientRect = () => scrollRect;
        }
      }}
    >
      <div
        ref={(el) => {
          contentRef.current = el;
          if (el) {
            el.getBoundingClientRect = () =>
              new DOMRect(
                scrollRect.left,
                scrollRect.top,
                scrollRect.width,
                contentHeight
              );
          }
        }}
      />
    </div>
  );
}

describe("useShortListScrollLock", () => {
  let root: Root | undefined;
  let container: HTMLDivElement | undefined;
  let barEl: HTMLDivElement | undefined;

  beforeEach(() => {
    (
      globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
    ).IS_REACT_ACT_ENVIRONMENT = true;
    useMusicStore.setState({
      queue: [sampleTrack],
      currentIndex: 0,
      isFullScreenPlayer: false,
    });
  });

  afterEach(() => {
    if (root) {
      act(() => root?.unmount());
    }
    container?.remove();
    barEl?.remove();
    root = undefined;
    container = undefined;
    barEl = undefined;
  });

  const mountBar = (top: number) => {
    barEl = document.createElement("div");
    barEl.setAttribute("data-now-playing-bar", "");
    barEl.getBoundingClientRect = () => new DOMRect(12, top, 360, 52);
    document.body.appendChild(barEl);
  };

  const renderHarness = (props: HarnessProps) => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    act(() => {
      root!.render(<LockHarness {...props} />);
    });
  };

  const getOverflowY = () =>
    (
      container?.querySelector(
        '[data-testid="scroll-el"]'
      ) as HTMLDivElement | null
    )?.style.overflowY ?? "";

  it("只有 2~3 首歌且未触及播放条时锁定滚动（overflowY: hidden）", () => {
    mountBar(660);
    renderHarness({
      scrollRect: new DOMRect(0, 100, 390, 700),
      contentHeight: 200,
      itemCount: 3,
    });
    expect(getOverflowY()).toBe("hidden");
  });

  it("内容触及播放条上方安全区时立即放开滚动", () => {
    mountBar(660);
    // scrollRect.top = 100, bar.top = 660, safeBottom = 644 -> contentHeight 560 超过安全线 544
    renderHarness({
      scrollRect: new DOMRect(0, 100, 390, 700),
      contentHeight: 560,
      itemCount: 10,
    });
    expect(getOverflowY()).toBe("");
  });

  it("长列表超出视口时正常允许滚动", () => {
    mountBar(660);
    renderHarness({
      scrollRect: new DOMRect(0, 100, 390, 700),
      contentHeight: 1200,
      itemCount: 24,
    });
    expect(getOverflowY()).toBe("");
  });
});
