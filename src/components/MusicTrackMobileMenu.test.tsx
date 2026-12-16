import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { MusicTrack } from "@/types/music";
import { useExitLayerStore } from "@/hooks/useExitLayer";
import { useMusicStore } from "@/store/music-store";

const {
  navigateMock,
  searchArtistsMock,
  searchAlbumsMock,
  resolveQqAlbumMidMock,
} = vi.hoisted(() => ({
  navigateMock: vi.fn(),
  searchArtistsMock: vi.fn(),
  searchAlbumsMock: vi.fn(),
  resolveQqAlbumMidMock: vi.fn(),
}));

vi.mock("react-router-dom", () => ({
  useNavigate: () => navigateMock,
  useLocation: () => ({ pathname: "/mine", search: "", state: null }),
}));

vi.mock("@/lib/storage-adapter", () => ({
  idbStorage: {
    getItem: vi.fn(),
    setItem: vi.fn(),
    removeItem: vi.fn(),
  },
}));

vi.mock("@/hooks/useMusicCover", () => ({
  useMusicCover: () => null,
}));

vi.mock("@/lib/netease/netease-api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/netease/netease-api")>()),
  searchArtists: searchArtistsMock,
  searchAlbums: searchAlbumsMock,
}));

vi.mock("@/lib/qqmusic/qqmusic-api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/qqmusic/qqmusic-api")>()),
  resolveQqAlbumMid: resolveQqAlbumMidMock,
}));

import { MusicTrackMobileMenu } from "./MusicTrackMobileMenu";

const flush = async () => {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });
};

describe("MusicTrackMobileMenu", () => {
  let container: HTMLDivElement | undefined;
  let root: Root | undefined;

  beforeEach(() => {
    (
      globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
    ).IS_REACT_ACT_ENVIRONMENT = true;
    vi.clearAllMocks();
    useExitLayerStore.setState({ stack: [] });
    useMusicStore.setState({
      searchQuery: "",
      searchIntent: null,
      searchResults: [],
    });
    document.body.style.pointerEvents = "";
  });

  afterEach(() => {
    if (root) {
      act(() => {
        root?.unmount();
      });
    }
    container?.remove();
    document.body.style.pointerEvents = "";
    root = undefined;
    container = undefined;
  });

  const renderMenu = (track: MusicTrack) => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);

    const onOpenChange = vi.fn((next: boolean) => {
      if (!root) return;
      root.render(
        <MusicTrackMobileMenu
          track={track}
          open={next}
          onOpenChange={onOpenChange}
          onAddToPlaylist={vi.fn()}
        />
      );
    });

    act(() => {
      root!.render(
        <MusicTrackMobileMenu
          track={track}
          open={true}
          onOpenChange={onOpenChange}
          onAddToPlaylist={vi.fn()}
        />
      );
    });

    return { onOpenChange };
  };

  it("本地音乐点击歌手时按网易云解析歌手 ID 并直接进入歌手详情页，同时关闭浮层", async () => {
    searchArtistsMock.mockResolvedValueOnce([
      { id: "6452", name: "周杰伦", picUrl: "", albumSize: 10 },
    ]);
    const localTrack: MusicTrack = {
      id: "local-1",
      name: "晴天",
      artist: ["周杰伦"],
      album: "叶惠美",
      pic_id: "/music/qt.mp3",
      url_id: "/music/qt.mp3",
      lyric_id: "/music/qt.mp3",
      source: "local",
    };

    const { onOpenChange } = renderMenu(localTrack);
    document.body.style.pointerEvents = "none";

    const artistBtn = Array.from(document.body.querySelectorAll("button")).find(
      (btn) => btn.textContent?.includes("歌手：周杰伦")
    );
    expect(artistBtn).toBeTruthy();

    await act(async () => {
      artistBtn!.click();
    });
    await flush();

    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(searchArtistsMock).toHaveBeenCalledWith("周杰伦");
    expect(navigateMock).toHaveBeenCalledWith(
      "/netease-artist/6452",
      undefined
    );
    expect(document.body.style.pointerEvents).not.toBe("none");
  });

  it("本地音乐多歌手时先关闭外层抽屉再打开选择歌手弹窗，选中后直跳网易云歌手页", async () => {
    searchArtistsMock.mockResolvedValueOnce([
      { id: "3684", name: "林俊杰", picUrl: "", albumSize: 20 },
    ]);
    const multiArtistLocalTrack: MusicTrack = {
      id: "local-2",
      name: "合唱曲",
      artist: ["周杰伦", "林俊杰"],
      album: "",
      pic_id: "/music/duo.mp3",
      url_id: "/music/duo.mp3",
      lyric_id: "/music/duo.mp3",
      source: "local",
    };

    const { onOpenChange } = renderMenu(multiArtistLocalTrack);

    const artistMenuBtn = Array.from(
      document.body.querySelectorAll("button")
    ).find((btn) => btn.textContent?.includes("歌手：周杰伦 / 林俊杰"));
    expect(artistMenuBtn).toBeTruthy();

    await act(async () => {
      artistMenuBtn!.click();
    });
    await flush();

    // 先关外层 Drawer 再弹 Dialog，避免双层 Modal 冲突
    expect(onOpenChange).toHaveBeenCalledWith(false);
    const dialogTitle = document.body.querySelector(
      '[data-slot="dialog-title"]'
    );
    expect(dialogTitle?.textContent).toBe("选择歌手");

    const jjfBtn = Array.from(document.body.querySelectorAll("button")).find(
      (btn) => btn.textContent?.trim() === "林俊杰"
    );
    expect(jjfBtn).toBeTruthy();

    await act(async () => {
      jjfBtn!.click();
    });
    await flush();

    expect(searchArtistsMock).toHaveBeenCalledWith("林俊杰");
    expect(navigateMock).toHaveBeenCalledWith(
      "/netease-artist/3684",
      undefined
    );
    expect(document.body.style.pointerEvents).not.toBe("none");
  });

  it("本地音乐网易云未命中歌手时兜底回退到单音源网易搜索", async () => {
    searchArtistsMock.mockResolvedValueOnce([]);
    const localTrack: MusicTrack = {
      id: "local-3",
      name: "冷门曲",
      artist: ["冷门独立歌手"],
      album: "",
      pic_id: "/music/indie.mp3",
      url_id: "/music/indie.mp3",
      lyric_id: "/music/indie.mp3",
      source: "local",
    };

    renderMenu(localTrack);

    const artistBtn = Array.from(document.body.querySelectorAll("button")).find(
      (btn) => btn.textContent?.includes("歌手：冷门独立歌手")
    );
    await act(async () => {
      artistBtn!.click();
    });
    await flush();

    expect(useMusicStore.getState().searchQuery).toBe("冷门独立歌手");
    expect(useMusicStore.getState().searchIntent).toEqual({
      type: "artist",
      artist: undefined,
      id: undefined,
      name: "冷门独立歌手",
    });
    expect(navigateMock).toHaveBeenCalledWith("/search", undefined);
  });

  it("本地音乐点击专辑时按网易云解析专辑 ID 并携带跨源回退信息", async () => {
    searchAlbumsMock.mockResolvedValueOnce([
      {
        id: "18905",
        name: "叶惠美",
        artistName: "周杰伦",
        picUrl: "",
        size: 11,
      },
    ]);
    const localTrack: MusicTrack = {
      id: "local-4",
      name: "晴天",
      artist: ["周杰伦"],
      album: "叶惠美",
      pic_id: "/music/qt.mp3",
      url_id: "/music/qt.mp3",
      lyric_id: "/music/qt.mp3",
      source: "local",
    };

    renderMenu(localTrack);

    const albumBtn = Array.from(document.body.querySelectorAll("button")).find(
      (btn) => btn.textContent?.includes("专辑：叶惠美")
    );
    expect(albumBtn).toBeTruthy();

    await act(async () => {
      albumBtn!.click();
    });
    await flush();

    expect(searchAlbumsMock).toHaveBeenCalledWith("叶惠美");
    expect(navigateMock).toHaveBeenCalledWith("/netease-album/18905", {
      state: { albumFallback: { name: "叶惠美", artist: "周杰伦" } },
    });
    expect(resolveQqAlbumMidMock).not.toHaveBeenCalled();
  });

  it("本地音乐网易云只搜到别人同名专辑时跳过，改走 QQ 音乐精准匹配原唱专辑", async () => {
    searchAlbumsMock.mockResolvedValueOnce([
      {
        id: "999999",
        name: "七里香",
        artistName: "路人甲",
        picUrl: "",
        size: 10,
      },
    ]);
    resolveQqAlbumMidMock.mockResolvedValueOnce("003DFRzD192KKD");
    const localTrack: MusicTrack = {
      id: "local-5",
      name: "七里香",
      artist: ["周杰伦"],
      album: "七里香",
      pic_id: "/music/qlx.mp3",
      url_id: "/music/qlx.mp3",
      lyric_id: "/music/qlx.mp3",
      source: "local",
    };

    renderMenu(localTrack);

    const albumBtn = Array.from(document.body.querySelectorAll("button")).find(
      (btn) => btn.textContent?.includes("专辑：七里香")
    );
    expect(albumBtn).toBeTruthy();

    await act(async () => {
      albumBtn!.click();
    });
    await flush();

    expect(resolveQqAlbumMidMock).toHaveBeenCalledWith("七里香", "周杰伦");
    expect(navigateMock).toHaveBeenCalledWith(
      "/qq-album/003DFRzD192KKD",
      undefined
    );
  });

  it("酷我歌曲点击专辑时优先解析 QQ 音乐专辑页，不误跳搜索列表", async () => {
    resolveQqAlbumMidMock.mockResolvedValueOnce("000I5jJB3blWeN");
    const kuwoTrack: MusicTrack = {
      id: "kuwo-1",
      name: "爱在西元前",
      artist: ["周杰伦"],
      album: "范特西",
      pic_id: "p",
      url_id: "u",
      lyric_id: "l",
      source: "kuwo",
    };

    renderMenu(kuwoTrack);

    const albumBtn = Array.from(document.body.querySelectorAll("button")).find(
      (btn) => btn.textContent?.includes("专辑：范特西")
    );
    expect(albumBtn).toBeTruthy();

    await act(async () => {
      albumBtn!.click();
    });
    await flush();

    expect(resolveQqAlbumMidMock).toHaveBeenCalledWith("范特西", "周杰伦");
    expect(navigateMock).toHaveBeenCalledWith(
      "/qq-album/000I5jJB3blWeN",
      undefined
    );
  });

  it("初次从闭合态点击更多按钮时先挂载抽屉并在下一帧打开，触发器保持同一节点", async () => {
    const rafCallbacks: FrameRequestCallback[] = [];
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
      rafCallbacks.push(cb);
      return rafCallbacks.length;
    });
    vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => {});

    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    const onOpenChange = vi.fn();
    const track: MusicTrack = {
      id: "t-lazy",
      name: "晴天",
      artist: ["周杰伦"],
      album: "叶惠美",
      pic_id: "p",
      url_id: "u",
      lyric_id: "l",
      source: "kuwo",
    };

    act(() => {
      root!.render(
        <MusicTrackMobileMenu
          track={track}
          open={false}
          onOpenChange={onOpenChange}
          onAddToPlaylist={vi.fn()}
        />
      );
    });

    const triggerBtn = container.querySelector(
      'button[title="更多"]'
    ) as HTMLButtonElement;
    expect(triggerBtn).toBeTruthy();

    act(() => {
      triggerBtn.click();
    });

    // 首帧只挂载抽屉闭合壳，不直接以 open=true 启动；且 trigger 按钮未重建
    expect(onOpenChange).not.toHaveBeenCalled();
    expect(container.querySelector('button[title="更多"]')).toBe(triggerBtn);
    expect(rafCallbacks.length).toBeGreaterThanOrEqual(1);

    act(() => {
      rafCallbacks.forEach((cb) => cb(16));
    });
    expect(onOpenChange).toHaveBeenCalledWith(true);

    vi.restoreAllMocks();
  });
});
