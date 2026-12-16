import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { PlaylistMarket } from "./PlaylistMarket";
import { useMusicStore } from "@/store/music-store";
import { useMarketSession } from "@/store/session/market-session";

vi.mock("@/lib/storage-adapter", () => ({
  idbStorage: {
    getItem: vi.fn(),
    setItem: vi.fn(),
    removeItem: vi.fn(),
  },
}));

vi.mock("@/hooks/use-root-pager", () => ({
  useIsRootTabActive: () => true,
  useRootPager: () => null,
}));

vi.mock("@/hooks/use-root-tab-swipe", () => ({
  useRootTabSwipe: () => undefined,
}));

vi.mock("@/hooks/use-pager-swipe", () => ({
  usePagerSwipe: vi.fn(),
}));

vi.mock("@/hooks/use-tab-indicator-sync", () => ({
  useTabIndicatorSync: () => ({
    indicatorRef: { current: null },
    mirrorRef: { current: null },
    barWidth: 0,
    hasIndicator: false,
    initialRect: null,
    handleTrackDrag: vi.fn(),
    handleTrackSettle: vi.fn(),
  }),
}));

const tabReclickMocks = vi.hoisted(() => ({
  handlers: [] as Array<() => void>,
}));

vi.mock("@/hooks/use-tab-reclick", () => ({
  useTabReclick: (_tabId: string, handler: () => void) => {
    tabReclickMocks.handlers[0] = handler;
  },
}));

vi.mock("@/hooks/use-pagination", () => ({
  usePagination: () => ({
    items: [
      {
        id: "pl-1",
        name: "测试歌单",
        coverUrl: "",
        playCount: 100,
      },
    ],
    offset: 1,
    hasMore: false,
    loading: false,
    fetching: false,
    observerTargetRef: { current: null },
    reset: vi.fn(),
    restore: vi.fn(),
  }),
}));

vi.mock("@/lib/netease/netease-api", () => ({
  getPlaylists: vi.fn().mockResolvedValue([]),
  getToplist: vi.fn().mockResolvedValue([]),
  getUserPlaylists: vi.fn().mockResolvedValue([]),
  getSubscribedAlbums: vi.fn().mockResolvedValue([]),
  getDailyRecommendSongs: vi.fn().mockResolvedValue([]),
  getShuffledRecommendSongs: vi.fn().mockResolvedValue([]),
  getRecommendPlaylists: vi.fn().mockResolvedValue([]),
  getArtistList: vi.fn().mockResolvedValue([]),
  getTopArtists: vi.fn().mockResolvedValue([]),
  getArtist: vi.fn().mockResolvedValue(null),
  getSimiSongs: vi.fn().mockResolvedValue([]),
  getPersonalFmSongs: vi.fn().mockResolvedValue([]),
  getPlayRecord: vi.fn().mockResolvedValue([]),
}));

vi.mock("@/lib/netease/netease-recommend", () => ({
  getPersonalizedRecommendSongs: vi.fn().mockResolvedValue({
    tracks: [],
    personalized: false,
    usedSeedCount: 0,
  }),
  getTrackIdentityKey: (t: { id: string; source: string }) =>
    `${t.source}_${t.id}`,
}));

vi.mock("@/components/MusicPlaylistView", () => ({
  MusicPlaylistView: () => (
    <div data-testid="music-playlist-view">songs-view</div>
  ),
}));

vi.mock("./PlaylistGrid", () => ({
  PlaylistGrid: () => <div data-testid="playlist-grid">grid</div>,
  PlaylistGridSkeleton: () => (
    <div data-testid="playlist-skeleton">skeleton</div>
  ),
}));

vi.mock("./BillboardEntryGrid", () => ({
  BillboardEntryGrid: () => <div data-testid="billboard-grid">bb-grid</div>,
}));

vi.mock("./BillboardHistoryDrawer", () => ({
  BillboardHistoryDrawer: () => <button type="button">往期</button>,
}));

vi.mock("@/components/ui/drawer", () => ({
  Drawer: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  DrawerTrigger: ({ children }: { children: ReactNode }) => <>{children}</>,
  DrawerContent: ({ children }: { children: ReactNode }) => (
    <div>{children}</div>
  ),
}));

vi.mock("@/components/ui/scroll-area", () => ({
  ScrollArea: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));

describe("PlaylistMarket 固定二级标题", () => {
  let container: HTMLDivElement | null = null;
  let root: Root | null = null;

  beforeEach(() => {
    (
      globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
    ).IS_REACT_ACT_ENVIRONMENT = true;
    tabReclickMocks.handlers = [];
    sessionStorage.clear();
    useMarketSession.getState().clearSession();
    useMusicStore.setState({
      lastPlaylistCategory: "全部",
      playlistCategoryOrder: null,
    });
  });

  afterEach(() => {
    act(() => root?.unmount());
    container?.remove();
    container = null;
    root = null;
  });

  const renderMarket = async () => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => {
      root!.render(
        <MemoryRouter>
          <PlaylistMarket />
        </MemoryRouter>
      );
      await Promise.resolve();
    });
    return container;
  };

  /**
   * 断言：指定文本所在的二级标题容器位于对应滚动容器（[data-market-pane]）之外且带有 shrink-0，
   * 确保滚动列表时二级标题固定不动。
   */
  const expectFixedSubHeaderOutsideScroller = (
    el: HTMLElement,
    barId: string,
    text: string
  ) => {
    const scroller = el.querySelector<HTMLElement>(
      `[data-market-pane="${barId}"]`
    );
    expect(scroller).not.toBeNull();
    expect(scroller!.className).toContain("overflow-y-auto");

    const headers = Array.from(
      el.querySelectorAll<HTMLElement>("[data-market-viewport] [data-tap-top]")
    );
    const matched = headers.find((h) => h.textContent?.includes(text));
    expect(matched).toBeDefined();
    expect(matched!.className).toContain("shrink-0");
    expect(matched!.className).toContain("shadow-sm");
    expect(scroller!.contains(matched!)).toBe(false);
  };

  it("各分类的二级标题均固定在滚动容器上方", async () => {
    const cases: Array<{ id: string; text: string }> = [
      { id: "mine", text: "创建" },
      { id: "recommend", text: "单曲推荐" },
      { id: "radar", text: "官方雷达" },
      { id: "artist", text: "热门歌手" },
      { id: "全部", text: "歌单广场" },
      { id: "toplist", text: "排行榜" },
    ];

    const el = await renderMarket();

    for (const item of cases) {
      await act(async () => {
        useMusicStore.getState().setLastPlaylistCategory(item.id);
        await Promise.resolve();
      });
      expectFixedSubHeaderOutsideScroller(el, item.id, item.text);
    }
  });

  it("歌单广场的筛选触发按钮为 button，避免点击时误触发顶栏回顶", async () => {
    const el = await renderMarket();
    const header = Array.from(
      el.querySelectorAll<HTMLElement>("[data-market-viewport] [data-tap-top]")
    ).find((h) => h.textContent?.includes("歌单广场"));
    expect(header).toBeDefined();
    const btn = header!.querySelector("button");
    expect(btn).not.toBeNull();
    expect(btn!.textContent).toContain("歌单广场");
  });

  it("常驻 Billboard 固定显示标题与子 tab 栏；从歌单广场筛选进入时隐藏重复标题但仍固定子 tab 栏", async () => {
    useMusicStore.setState({
      playlistCategoryOrder: ["Billboard"],
      lastPlaylistCategory: "Billboard",
    });

    const el = await renderMarket();
    expectFixedSubHeaderOutsideScroller(el, "Billboard", "Billboard 榜单");
    expectFixedSubHeaderOutsideScroller(el, "Billboard", "歌曲");

    await act(async () => {
      useMusicStore.getState().setLastPlaylistCategory("全部");
      useMarketSession.getState().setMarketFilter("Billboard");
      await Promise.resolve();
    });

    const scroller = el.querySelector<HTMLElement>('[data-market-pane="全部"]');
    expect(scroller).not.toBeNull();
    expect(scroller!.textContent).not.toContain("歌曲");
    const allPaneWrapper = scroller!.closest('[class*="contain:layout_style"]');
    expect(allPaneWrapper?.textContent).not.toContain("Billboard 榜单");
    expectFixedSubHeaderOutsideScroller(el, "全部", "Billboard");
    expectFixedSubHeaderOutsideScroller(el, "全部", "歌曲");
  });

  it("推荐页多个二级 tab 切换（含点击与再次点底栏切换）时保留各自的滚动位置，不回到顶部", async () => {
    useMusicStore.setState({ lastPlaylistCategory: "recommend" });
    const el = await renderMarket();

    const songsPane = el.querySelector<HTMLElement>(
      '[data-market-subpane="songs"]'
    );
    expect(songsPane).not.toBeNull();

    // 在「单曲推荐」滚到 480px
    act(() => {
      songsPane!.scrollTop = 480;
      songsPane!.dispatchEvent(new Event("scroll"));
    });

    // 点击切换到「歌单推荐」
    const playlistsBtn = el.querySelector<HTMLButtonElement>(
      '[data-subtab-id="playlists"]'
    );
    expect(playlistsBtn).not.toBeNull();
    await act(async () => {
      playlistsBtn!.click();
      await Promise.resolve();
    });

    const playlistsPane = el.querySelector<HTMLElement>(
      '[data-market-subpane="playlists"]'
    );
    expect(playlistsPane).not.toBeNull();
    expect(playlistsPane!.className).not.toContain("hidden");
    expect(songsPane!.className).toContain("hidden");
    expect(playlistsPane!.scrollTop).toBe(0);

    // 在「歌单推荐」滚到 240px
    act(() => {
      playlistsPane!.scrollTop = 240;
      playlistsPane!.dispatchEvent(new Event("scroll"));
    });

    // 切回「单曲推荐」：应精准恢复到 480px
    const songsBtn = el.querySelector<HTMLButtonElement>(
      '[data-subtab-id="songs"]'
    );
    await act(async () => {
      songsBtn!.click();
      await Promise.resolve();
    });
    expect(songsPane!.scrollTop).toBe(480);

    // 再次点击底部「发现」tab 触发循环切换回「歌单推荐」：应保留在 240px，而不是回到 0
    await act(async () => {
      tabReclickMocks.handlers.forEach((fn) => fn());
      await Promise.resolve();
    });
    expect(playlistsPane!.className).not.toContain("hidden");
    expect(playlistsPane!.scrollTop).toBe(240);
  });

  it("我的与 Billboard 的二级 tab 切换同样保留各自的滚动位置", async () => {
    useMusicStore.setState({
      playlistCategoryOrder: ["Billboard"],
      lastPlaylistCategory: "mine",
      lastMineTab: "created",
      lastBillboardGroup: "songs",
    });

    const el = await renderMarket();

    // 1. 「我的」：创建 <-> 收藏
    const createdPane = el.querySelector<HTMLElement>(
      '[data-market-subpane="created"]'
    );
    expect(createdPane).not.toBeNull();
    act(() => {
      createdPane!.scrollTop = 360;
      createdPane!.dispatchEvent(new Event("scroll"));
    });

    const subscribedBtn = el.querySelector<HTMLButtonElement>(
      '[data-subtab-id="subscribed"]'
    );
    await act(async () => {
      subscribedBtn!.click();
      await Promise.resolve();
    });
    const subscribedPane = el.querySelector<HTMLElement>(
      '[data-market-subpane="subscribed"]'
    );
    act(() => {
      subscribedPane!.scrollTop = 180;
      subscribedPane!.dispatchEvent(new Event("scroll"));
    });

    const createdBtn = el.querySelector<HTMLButtonElement>(
      '[data-subtab-id="created"]'
    );
    await act(async () => {
      createdBtn!.click();
      await Promise.resolve();
    });
    expect(createdPane!.scrollTop).toBe(360);
    await act(async () => {
      subscribedBtn!.click();
      await Promise.resolve();
    });
    expect(subscribedPane!.scrollTop).toBe(180);

    // 2. 「Billboard」：歌曲 <-> 专辑
    await act(async () => {
      useMusicStore.getState().setLastPlaylistCategory("Billboard");
      await Promise.resolve();
    });

    const bbSongsPane = el.querySelector<HTMLElement>(
      '[data-market-subpane="songs"]'
    );
    expect(bbSongsPane).not.toBeNull();
    act(() => {
      bbSongsPane!.scrollTop = 520;
      bbSongsPane!.dispatchEvent(new Event("scroll"));
    });

    const albumsBtn = el.querySelector<HTMLButtonElement>(
      '[data-subtab-id="albums"]'
    );
    await act(async () => {
      albumsBtn!.click();
      await Promise.resolve();
    });
    const bbAlbumsPane = el.querySelector<HTMLElement>(
      '[data-market-subpane="albums"]'
    );
    expect(bbAlbumsPane).not.toBeNull();
    act(() => {
      bbAlbumsPane!.scrollTop = 290;
      bbAlbumsPane!.dispatchEvent(new Event("scroll"));
    });

    const bbSongsBtn = el.querySelector<HTMLButtonElement>(
      '[data-subtab-id="songs"]'
    );
    await act(async () => {
      bbSongsBtn!.click();
      await Promise.resolve();
    });
    expect(bbSongsPane!.scrollTop).toBe(520);
    await act(async () => {
      albumsBtn!.click();
      await Promise.resolve();
    });
    expect(bbAlbumsPane!.scrollTop).toBe(290);
  });
});
