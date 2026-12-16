import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, useRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MusicTrackList } from "./MusicTrackList";
import type { MusicTrack } from "@/types/music";

vi.mock("@/lib/storage-adapter", () => ({
  idbStorage: {
    getItem: vi.fn(),
    setItem: vi.fn(),
    removeItem: vi.fn(),
  },
}));

vi.mock("./MusicTrackItem", () => ({
  MusicTrackItem: ({ track }: { track: MusicTrack }) => (
    <div data-testid={`track-${track.id}`}>{track.name}</div>
  ),
}));

vi.mock("./AddToPlaylistDrawer", () => ({
  AddToPlaylistDrawer: () => null,
}));

const tracks: MusicTrack[] = Array.from({ length: 10 }, (_, i) => ({
  id: `track-${i}`,
  name: `Song ${i}`,
  artist: ["Artist"],
  album: "Album",
  pic_id: `pic-${i}`,
  url_id: `url-${i}`,
  lyric_id: `lyric-${i}`,
  source: "netease",
}));

function ListHarness() {
  const scrollRef = useRef<HTMLDivElement>(null);
  return (
    <div
      ref={(el) => {
        scrollRef.current = el;
        if (el) {
          Object.defineProperty(el, "clientHeight", {
            configurable: true,
            value: 500,
          });
          el.getBoundingClientRect = () => new DOMRect(0, 100, 390, 500);
        }
      }}
    >
      <MusicTrackList
        tracks={tracks}
        scrollContainerRef={scrollRef}
        noBottomSpacer
        dense
        onPlay={vi.fn()}
      />
    </div>
  );
}

describe("MusicTrackList", () => {
  let root: Root | undefined;
  let container: HTMLDivElement | undefined;
  const origGetBoundingClientRect = Element.prototype.getBoundingClientRect;

  beforeEach(() => {
    (
      globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
    ).IS_REACT_ACT_ENVIRONMENT = true;
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe = vi.fn();
        unobserve = vi.fn();
        disconnect = vi.fn();
      }
    );
    Element.prototype.getBoundingClientRect = function () {
      if (
        this.className &&
        String(this.className).includes("relative w-full")
      ) {
        return new DOMRect(0, 140, 390, 500);
      }
      return origGetBoundingClientRect.call(this);
    };
  });

  afterEach(() => {
    if (root) {
      act(() => root?.unmount());
    }
    container?.remove();
    Element.prototype.getBoundingClientRect = origGetBoundingClientRect;
    vi.unstubAllGlobals();
    root = undefined;
    container = undefined;
  });

  it("有 scrollMargin 时容器高度保留完整行高，不再重复减去 scrollMargin", () => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);

    act(() => {
      root!.render(<ListHarness />);
    });

    const listContainer = container.querySelector(
      "div.relative.w-full"
    ) as HTMLDivElement | null;
    expect(listContainer).not.toBeNull();
    // 10 条 * dense 50px = 500px；若误减 40px scrollMargin 会变成 460px
    expect(listContainer!.style.height).toBe("500px");
  });

  it("监听上方兄弟节点和内容包装层尺寸变化，避免简介展开后首部歌曲丢失", () => {
    const observed = new Set<Element>();
    const observers: Array<{
      cb: ResizeObserverCallback;
      elements: Set<Element>;
      instance: ResizeObserver;
    }> = [];
    vi.stubGlobal(
      "ResizeObserver",
      class {
        private entry: {
          cb: ResizeObserverCallback;
          elements: Set<Element>;
          instance: ResizeObserver;
        };
        constructor(cb: ResizeObserverCallback) {
          this.entry = {
            cb,
            elements: new Set<Element>(),
            instance: this as unknown as ResizeObserver,
          };
          observers.push(this.entry);
        }
        observe = vi.fn((el: Element) => {
          observed.add(el);
          this.entry.elements.add(el);
        });
        unobserve = vi.fn();
        disconnect = vi.fn();
      }
    );

    let headerExpanded = false;
    function DetailWithExpandableHeader() {
      const scrollRef = useRef<HTMLDivElement>(null);
      return (
        <div
          ref={(el) => {
            scrollRef.current = el;
            if (el) {
              Object.defineProperty(el, "clientHeight", {
                configurable: true,
                value: 500,
              });
              Object.defineProperty(el, "offsetHeight", {
                configurable: true,
                value: 500,
              });
              Object.defineProperty(el, "offsetWidth", {
                configurable: true,
                value: 390,
              });
              el.getBoundingClientRect = () => new DOMRect(0, 0, 390, 500);
            }
          }}
        >
          <div data-testid="content-wrapper">
            <div data-testid="album-header" />
            <MusicTrackList
              tracks={tracks}
              scrollContainerRef={scrollRef}
              noBottomSpacer
              dense
              onPlay={vi.fn()}
            />
          </div>
        </div>
      );
    }

    Element.prototype.getBoundingClientRect = function () {
      if (
        this.className &&
        String(this.className).includes("relative w-full")
      ) {
        const sc = this.closest("[data-testid]")?.parentElement;
        const scScrollTop = sc?.scrollTop ?? 0;
        const absTop = headerExpanded ? 840 : 240;
        return new DOMRect(0, absTop - scScrollTop, 390, 500);
      }
      return origGetBoundingClientRect.call(this);
    };

    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);

    act(() => {
      root!.render(<DetailWithExpandableHeader />);
    });

    const contentWrapper = container.querySelector(
      '[data-testid="content-wrapper"]'
    )!;
    const albumHeader = container.querySelector(
      '[data-testid="album-header"]'
    )!;
    expect(observed.has(contentWrapper)).toBe(true);
    expect(observed.has(albumHeader)).toBe(true);

    // 模拟展开超长简介（列表起点从 240 下移到 840），然后向下滚动 scrollTop=840 到歌曲列表顶部
    headerExpanded = true;
    const scrollEl = container.firstElementChild as HTMLDivElement;
    Object.defineProperty(scrollEl, "scrollTop", {
      configurable: true,
      value: 840,
    });
    act(() => {
      for (const obs of observers) {
        if (obs.elements.has(albumHeader) || obs.elements.has(contentWrapper)) {
          obs.cb([], obs.instance);
        }
      }
      scrollEl.dispatchEvent(new Event("scroll"));
    });

    // scrollMargin 同步更新为 840 后，即使 scrollTop=840，第 1 首 Song 0 仍会正常渲染在列表顶部
    expect(
      container.querySelector('[data-testid="track-track-0"]')
    ).not.toBeNull();
  });
});
