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
});
