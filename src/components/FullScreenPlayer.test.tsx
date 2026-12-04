import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { FullScreenPlayer } from "./FullScreenPlayer";
import { useMusicStore } from "@/store/music-store";
import type { MusicTrack } from "@/types/music";

vi.mock("@/lib/storage-adapter", () => ({
  idbStorage: {
    getItem: vi.fn(),
    setItem: vi.fn(),
    removeItem: vi.fn(),
  },
}));

vi.mock("@/hooks/useCoverColors", () => ({
  useCoverColors: () => ({ colors: null }),
}));

vi.mock("@/hooks/useCoverWhiteBands", () => ({
  useCoverWhiteBands: () => 1,
}));

vi.mock("@/hooks/useLandscapeMode", () => ({
  useLandscapeMode: () => ({
    isLandscapeMode: false,
    enter: vi.fn(),
    exit: vi.fn(),
  }),
}));

vi.mock("@/hooks/useSystemBarsStyleOverride", () => ({
  useSystemBarsStyleOverride: vi.fn(),
}));

vi.mock("@/hooks/useIsDarkTheme", () => ({
  useIsDarkTheme: () => true,
}));

vi.mock("./LyricsPanel", () => ({
  LyricsPanel: ({ visible }: { visible?: boolean }) => (
    <div data-testid="lyrics-panel" data-visible={String(visible)} />
  ),
}));

vi.mock("./PlayerQueueDrawer", () => ({
  PlayerQueueDrawer: ({ trigger }: { trigger: ReactNode }) => <>{trigger}</>,
}));

vi.mock("./MusicTrackMobileMenu", () => ({
  MusicTrackMobileMenu: () => null,
}));

vi.mock("./MusicCommentsDrawer", () => ({
  MusicCommentsDrawer: () => null,
}));

vi.mock("./AddToPlaylistDrawer", () => ({
  AddToPlaylistDrawer: () => null,
}));

vi.mock("./settings/QualityDrawer", () => ({
  QualityDrawer: () => null,
}));

vi.mock("./CoverStyleMenu", () => ({
  CoverStyleMenu: () => null,
}));

const sampleTrack: MusicTrack = {
  id: "track-1",
  name: "Test Song",
  artist: ["Artist"],
  album: "Album",
  pic_id: "",
  url_id: "url-1",
  lyric_id: "lyric-1",
  source: "netease",
};

describe("FullScreenPlayer", () => {
  let root: Root | undefined;
  let container: HTMLDivElement | undefined;

  beforeEach(() => {
    (
      globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
    ).IS_REACT_ACT_ENVIRONMENT = true;
    useMusicStore.setState({
      queue: [sampleTrack],
      currentIndex: 0,
      isPlaying: false,
      isLoading: false,
      coverUrl: null,
    });
  });

  afterEach(() => {
    if (root) {
      act(() => root?.unmount());
    }
    container?.remove();
    root = undefined;
    container = undefined;
  });

  it("单击内容区原地淡入淡出切换封面与歌词，不触发左右滑动切歌词", () => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);

    act(() => {
      root!.render(<FullScreenPlayer isFullScreen onClose={vi.fn()} />);
    });

    const lyricsPanel = document.body.querySelector(
      '[data-testid="lyrics-panel"]'
    ) as HTMLElement;
    expect(lyricsPanel).not.toBeNull();
    expect(lyricsPanel.dataset.visible).toBe("false");

    const lyricsLayer = lyricsPanel.parentElement as HTMLElement;
    const coverLayer = lyricsLayer.previousElementSibling as HTMLElement;
    const stage = lyricsLayer.parentElement as HTMLElement;
    const gestureArea = stage.parentElement as HTMLElement;

    // 不再使用横向滑轨与 -translate-x-full
    expect(stage.className).not.toContain("-translate-x-full");
    expect(coverLayer.className).toContain("opacity-100");
    expect(lyricsLayer.className).toContain("opacity-0");

    act(() => {
      gestureArea.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });

    expect(lyricsPanel.dataset.visible).toBe("true");
    expect(stage.className).not.toContain("-translate-x-full");
    expect(coverLayer.className).toContain("opacity-0");
    expect(lyricsLayer.className).toContain("opacity-100");
  });
});
