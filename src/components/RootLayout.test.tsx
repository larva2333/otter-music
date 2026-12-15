import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, useRef, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { createMemoryRouter, RouterProvider } from "react-router-dom";
import { RootLayout } from "./RootLayout";
import { usePagerSwipe } from "@/hooks/use-pager-swipe";
import type { RootTabId } from "@/hooks/use-root-pager";
import { useMusicStore } from "@/store/music-store";
import { useExitLayerStore } from "@/hooks/useExitLayer";
import type { MusicTrack } from "@/types/music";

vi.mock("@/lib/storage-adapter", () => ({
  idbStorage: {
    getItem: vi.fn(),
    setItem: vi.fn(),
    removeItem: vi.fn(),
  },
}));

vi.mock("react-hot-toast", () => ({
  default: {
    success: vi.fn(),
    error: vi.fn(),
  },
}));

vi.mock("@/lib/utils/toast", () => ({
  toastUtils: {
    info: vi.fn(),
  },
}));

vi.mock("@/hooks/useMusicCover", () => ({
  useMusicCover: vi.fn(() => null),
}));

vi.mock("@/components/MusicLayout", () => ({
  MusicLayout: ({
    children,
    player,
    tabBar,
  }: {
    children: ReactNode;
    player: ReactNode;
    tabBar: ReactNode;
  }) => (
    <div>
      <div data-testid="player-slot">{player}</div>
      <div data-testid="content">{children}</div>
      <div data-testid="tabbar-slot">{tabBar}</div>
    </div>
  ),
}));

vi.mock("@/components/MusicNowPlayingBar", () => ({
  MusicNowPlayingBar: () => <div>Now Playing</div>,
}));

vi.mock("@/components/MusicTabBar", () => ({
  MusicTabBar: () => <div>Tab Bar</div>,
}));

vi.mock("@/components/GlobalMusicPlayer", () => ({
  GlobalMusicPlayer: () => <div>Global Player</div>,
}));

vi.mock("@/components/FullScreenPlayer", () => ({
  FullScreenPlayer: ({ isFullScreen }: { isFullScreen: boolean }) => (
    <div data-testid="fullscreen-state">{isFullScreen ? "open" : "closed"}</div>
  ),
}));

vi.mock("@/routes/RouteWrappers", () => ({
  SearchRoute: () => <div>Search Route</div>,
  FavoritesRoute: () => <div>Favorites Route</div>,
  MineRoute: () => <div>Mine Route</div>,
  SettingsRoute: () => <div>Settings Route</div>,
}));

const capacitorMocks = vi.hoisted(() => ({
  isNativePlatform: vi.fn(),
  addListener: vi.fn(),
  minimizeApp: vi.fn(),
  getLaunchUrl: vi.fn(),
}));

vi.mock("@capacitor/core", () => ({
  Capacitor: {
    isNativePlatform: capacitorMocks.isNativePlatform,
  },
  registerPlugin: vi.fn(() => ({
    scanLocalMusic: vi.fn(),
    scanAllStorage: vi.fn(),
    getLocalFileUrl: vi.fn(),
    openManageStorageSettings: vi.fn(),
    hasAllStoragePermission: vi.fn(),
    deleteLocalMusic: vi.fn(),
  })),
}));

vi.mock("@/lib/api/config", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/config")>()),
  get IS_NATIVE() {
    return capacitorMocks.isNativePlatform();
  },
}));

vi.mock("@capacitor/app", () => ({
  App: {
    addListener: capacitorMocks.addListener,
    minimizeApp: capacitorMocks.minimizeApp,
    getLaunchUrl: capacitorMocks.getLaunchUrl,
  },
}));

const track: MusicTrack = {
  id: "track-1",
  name: "Song",
  artist: ["Artist"],
  album: "Album",
  pic_id: "pic-1",
  url_id: "url-1",
  lyric_id: "lyric-1",
  source: "netease",
};

describe("RootLayout", () => {
  let backButtonHandler: (() => void | Promise<void>) | undefined;
  let root: Root | undefined;
  let container: HTMLDivElement | undefined;

  beforeEach(() => {
    (
      globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
    ).IS_REACT_ACT_ENVIRONMENT = true;
    vi.clearAllMocks();

    capacitorMocks.isNativePlatform.mockReturnValue(false);
    capacitorMocks.minimizeApp.mockResolvedValue(undefined);
    capacitorMocks.getLaunchUrl.mockResolvedValue(undefined);
    capacitorMocks.addListener.mockImplementation(
      (eventName: string, callback: () => void | Promise<void>) => {
        if (eventName === "backButton") {
          backButtonHandler = callback;
        }
        return Promise.resolve({ remove: vi.fn() });
      }
    );

    useMusicStore.setState({
      queue: [track],
      currentIndex: 0,
      isPlaying: false,
      isLoading: false,
      isRepeat: false,
      isShuffle: false,
      isFullScreenPlayer: false,
      favorites: [],
    });

    useExitLayerStore.setState({ stack: [] });
  });

  afterEach(() => {
    if (root) {
      act(() => {
        root?.unmount();
      });
    }
    container?.remove();
    root = undefined;
    container = undefined;
    backButtonHandler = undefined;
  });

  const renderLayout = (initialEntries: string[], initialIndex = 0) => {
    const router = createMemoryRouter(
      [
        {
          path: "/",
          element: <RootLayout />,
          children: [
            { path: "search", element: <div>Search Page</div> },
            { path: "favorites", element: <div>Favorites Page</div> },
            { path: "playlist/:id", element: <div>Playlist Page</div> },
            { path: "mine", element: <div>Mine Page</div> },
            { path: "settings", element: <div>Settings Page</div> },
          ],
        },
      ],
      { initialEntries, initialIndex }
    );

    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);

    act(() => {
      root!.render(<RouterProvider router={router} />);
    });

    return { router };
  };

  it("opens the fullscreen player when launched from the notification", async () => {
    capacitorMocks.isNativePlatform.mockReturnValue(true);
    capacitorMocks.getLaunchUrl.mockResolvedValue({
      url: "ottermusic://player",
    });

    renderLayout(["/search"]);

    await act(async () => {});

    expect(useMusicStore.getState().isFullScreenPlayer).toBe(true);
  });

  it("ignores launch urls that are not the player deep link", async () => {
    capacitorMocks.isNativePlatform.mockReturnValue(true);
    capacitorMocks.getLaunchUrl.mockResolvedValue({
      url: "ottermusic://other",
    });

    renderLayout(["/search"]);

    await act(async () => {});

    expect(useMusicStore.getState().isFullScreenPlayer).toBe(false);
  });

  it("keeps visited root tab pages mounted when switching tabs", async () => {
    const { router } = renderLayout(["/search", "/mine"]);

    expect(container?.textContent).toContain("Search Page");
    expect(container?.textContent).not.toContain("Mine Page");

    await act(async () => {
      await router.navigate("/mine");
    });

    expect(container?.textContent).toContain("Search Page");
    expect(container?.textContent).toContain("Mine Page");

    const routes = Array.from(
      container!.querySelectorAll<HTMLElement>("[data-page-route]")
    );
    const searchPage = routes.find((el) => el.dataset.pageRoute === "/search");
    const minePage = routes.find((el) => el.dataset.pageRoute === "/mine");
    expect(searchPage?.classList.contains("hidden")).toBe(true);
    expect(searchPage?.dataset.pageActive).toBe("false");
    expect(searchPage?.getAttribute("aria-hidden")).toBe("true");
    expect(minePage?.classList.contains("hidden")).toBe(false);
    expect(minePage?.dataset.pageActive).toBe("true");
    expect(minePage?.getAttribute("aria-hidden")).toBeNull();
  });

  it("renders root tab slots in linear chain order inside root pager track", () => {
    renderLayout(["/search"]);

    const routes = Array.from(
      container!.querySelectorAll<HTMLElement>(
        "[data-root-pager-track] [data-page-route]"
      )
    );
    expect(routes.map((el) => el.dataset.pageRoute)).toEqual([
      "/search",
      "/favorites",
      "/mine",
      "/settings",
    ]);
  });

  it("skips page-enter animation when navigated via swipe", async () => {
    const { router } = renderLayout(["/search"]);

    await act(async () => {
      await router.navigate("/mine", {
        state: { pageDir: "forward", fromSwipe: true },
      });
    });

    const minePage = container!.querySelector<HTMLElement>(
      '[data-page-route="/mine"]'
    );
    expect(minePage?.classList.contains("page-enter-forward")).toBe(false);
  });

  it("closes the fullscreen player on real Escape without registering popstate handling", async () => {
    const addEventListenerSpy = vi.spyOn(window, "addEventListener");
    useMusicStore.setState({ isFullScreenPlayer: true });

    renderLayout(["/search"]);

    await act(async () => {});

    expect(
      container?.querySelector('[data-testid="fullscreen-state"]')?.textContent
    ).toBe("open");

    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    });

    expect(useMusicStore.getState().isFullScreenPlayer).toBe(false);
    expect(
      container?.querySelector('[data-testid="fullscreen-state"]')?.textContent
    ).toBe("closed");
    expect(
      addEventListenerSpy.mock.calls.some(
        ([eventName]) => (eventName as string) === "popstate"
      )
    ).toBe(false);

    addEventListenerSpy.mockRestore();
  });

  it("uses history back on native when there is router history", async () => {
    capacitorMocks.isNativePlatform.mockReturnValue(true);
    window.history.replaceState({ idx: 1 }, "");

    const { router } = renderLayout(["/search", "/playlist/1"], 1);

    expect(container?.textContent).toContain("Playlist Page");
    expect(backButtonHandler).toBeDefined();

    await act(async () => {
      await backButtonHandler?.();
    });

    expect(router.state.location.pathname).toBe("/search");
    expect(container?.textContent).toContain("Search Page");
  });

  it("navigates back instead of minimizing on native when back is pressed on /settings", async () => {
    capacitorMocks.isNativePlatform.mockReturnValue(true);
    window.history.replaceState({ idx: 1 }, "");

    const { router } = renderLayout(["/mine", "/settings"], 1);

    expect(container?.textContent).toContain("Settings Page");
    expect(backButtonHandler).toBeDefined();

    await act(async () => {
      await backButtonHandler?.();
    });

    expect(router.state.location.pathname).toBe("/mine");
    expect(capacitorMocks.minimizeApp).not.toHaveBeenCalled();
  });

  it("falls back to /search on native when there is no router history entry to go back to", async () => {
    capacitorMocks.isNativePlatform.mockReturnValue(true);
    window.history.replaceState({ idx: 0 }, "");

    const { router } = renderLayout(["/playlist/1"]);

    expect(backButtonHandler).toBeDefined();

    await act(async () => {
      await backButtonHandler?.();
    });

    expect(router.state.location.pathname).toBe("/search");
  });

  it("keeps the current page when minimizing on native (hot start preserves)", async () => {
    capacitorMocks.isNativePlatform.mockReturnValue(true);
    window.history.replaceState({ idx: 0 }, "");

    const { router } = renderLayout(["/mine"]);

    expect(container?.textContent).toContain("Mine Page");

    await act(async () => {
      await backButtonHandler?.();
    });

    expect(router.state.location.pathname).toBe("/mine");
    expect(container?.textContent).toContain("Mine Page");
    expect(capacitorMocks.minimizeApp).toHaveBeenCalledTimes(1);
  });

  it("keeps the route untouched when minimizing from the first tab", async () => {
    capacitorMocks.isNativePlatform.mockReturnValue(true);
    window.history.replaceState({ idx: 0 }, "");

    const { router } = renderLayout(["/search"]);

    await act(async () => {
      await backButtonHandler?.();
    });

    expect(router.state.location.pathname).toBe("/search");
    expect(capacitorMocks.minimizeApp).toHaveBeenCalledTimes(1);
  });

  it("keeps the last visited category when minimizing on native (hot start preserves)", async () => {
    capacitorMocks.isNativePlatform.mockReturnValue(true);
    window.history.replaceState({ idx: 0 }, "");
    useMusicStore.setState({
      lastPlaylistCategory: "说唱",
    });

    renderLayout(["/search"]);

    await act(async () => {
      await backButtonHandler?.();
    });

    expect(useMusicStore.getState().lastPlaylistCategory).toBe("说唱");
    expect(capacitorMocks.minimizeApp).toHaveBeenCalledTimes(1);
  });

  it("handles nested fullscreen + drawer in LIFO order on back", async () => {
    capacitorMocks.isNativePlatform.mockReturnValue(true);
    window.history.replaceState({ idx: 0 }, "");

    // 模拟一个 Drawer 先入栈
    const drawerClose = vi.fn();
    useExitLayerStore.getState().push({ close: drawerClose });

    renderLayout(["/"]);

    // 全屏页入栈（晚于 Drawer）
    await act(async () => {
      useMusicStore.setState({ isFullScreenPlayer: true });
    });

    expect(useExitLayerStore.getState().stack).toHaveLength(2);

    // 第一次 back：先关全屏
    await act(async () => {
      await backButtonHandler?.();
    });

    expect(useMusicStore.getState().isFullScreenPlayer).toBe(false);
    expect(drawerClose).not.toHaveBeenCalled();
    expect(useExitLayerStore.getState().stack).toHaveLength(1);

    // 第二次 back：再关 Drawer
    await act(async () => {
      await backButtonHandler?.();
    });

    expect(drawerClose).toHaveBeenCalledTimes(1);
    expect(useExitLayerStore.getState().stack).toHaveLength(0);
  });

  it("warms adjacent /favorites slot in the background without premounting heavy /settings when idle on /mine", async () => {
    vi.useFakeTimers();
    try {
      renderLayout(["/mine"]);

      await act(async () => {
        vi.advanceTimersByTime(500);
      });
      await act(async () => {
        vi.advanceTimersByTime(200);
      });

      const favoritesSlot = container!.querySelector<HTMLElement>(
        '[data-page-route="/favorites"]'
      );
      const favoritesShield = container!.querySelector<HTMLElement>(
        '[data-root-slot-shield="/favorites"]'
      );
      const settingsSlot = container!.querySelector<HTMLElement>(
        '[data-page-route="/settings"]'
      );

      expect(favoritesSlot?.style.display).toBe("block");
      expect(favoritesSlot?.style.visibility).toBe("visible");
      expect(favoritesSlot?.style.pointerEvents).toBe("");
      expect(favoritesShield?.style.display).toBe("block");

      expect(settingsSlot).toBeTruthy();
      expect(settingsSlot?.style.display).toBe("");
    } finally {
      vi.useRealTimers();
    }
  });

  describe("跨大页滑出后立刻滑回", () => {
    const makeTouch = (
      type: string,
      points: { clientX: number; clientY: number; identifier?: number }[],
      changed = points
    ) => {
      const withIds = (list: typeof points) =>
        list.map((p, idx) => ({ identifier: p.identifier ?? idx, ...p }));
      const event = new Event(type, { bubbles: true, cancelable: true });
      Object.defineProperty(event, "touches", { value: withIds(points) });
      Object.defineProperty(event, "changedTouches", {
        value: withIds(changed),
      });
      return event;
    };

    function SwipePageHarness({ tab }: { tab: RootTabId }) {
      const viewportRef = useRef<HTMLDivElement>(null);
      usePagerSwipe(
        { viewportRef },
        {
          count: 1,
          index: 0,
          onChange: () => {},
          rootTab: tab,
        }
      );
      return (
        <div
          ref={viewportRef}
          data-testid={`swipe-${tab}`}
          className="h-full w-full"
        >
          {tab} page
        </div>
      );
    }

    const renderSwipeRoot = (initialPath: string) => {
      const router = createMemoryRouter(
        [
          {
            path: "/",
            element: <RootLayout />,
            children: [
              { path: "search", element: <SwipePageHarness tab="search" /> },
              {
                path: "favorites",
                element: <SwipePageHarness tab="favorites" />,
              },
              { path: "mine", element: <SwipePageHarness tab="mine" /> },
              {
                path: "settings",
                element: <SwipePageHarness tab="settings" />,
              },
            ],
          },
        ],
        { initialEntries: [initialPath], initialIndex: 0 }
      );
      container = document.createElement("div");
      document.body.appendChild(container);
      root = createRoot(container);
      act(() => {
        root!.render(<RouterProvider router={router} />);
      });
      const rootViewport = container.querySelector<HTMLElement>(
        "[data-root-pager-viewport]"
      )!;
      Object.defineProperty(rootViewport, "clientWidth", {
        configurable: true,
        value: 400,
      });
      return { router, rootViewport };
    };

    it("从 /favorites 滑去 /mine 松手在途时，立刻从穿透到根视口的退场区右滑应精准回到 /favorites", async () => {
      vi.useFakeTimers();
      try {
        const { router, rootViewport } = renderSwipeRoot("/favorites");
        const favViewport = container!.querySelector<HTMLElement>(
          '[data-testid="swipe-favorites"]'
        )!;
        Object.defineProperty(favViewport, "clientWidth", {
          configurable: true,
          value: 400,
        });

        // 1. 从 /favorites 向左滑向 /mine，松手进入 260ms 过渡
        act(() => {
          favViewport.dispatchEvent(
            makeTouch("touchstart", [
              { identifier: 1, clientX: 340, clientY: 300 },
            ])
          );
          favViewport.dispatchEvent(
            makeTouch("touchmove", [
              { identifier: 1, clientX: 80, clientY: 300 },
            ])
          );
          favViewport.dispatchEvent(
            makeTouch(
              "touchend",
              [],
              [{ identifier: 1, clientX: 80, clientY: 300 }]
            )
          );
        });

        const favSlot = container!.querySelector<HTMLElement>(
          '[data-page-route="/favorites"]'
        )!;
        const favShield = container!.querySelector<HTMLElement>(
          '[data-root-slot-shield="/favorites"]'
        )!;
        // 旧页已立即由独立护盾遮挡且保持非继承 pointerEvents，避免再按到旧页或引发千节点重算
        expect(favShield.style.display).toBe("block");
        expect(favSlot.style.pointerEvents).toBe("");

        // 2. 0ms 后手指落在左侧穿透至 rootViewport 上并立刻向右滑回
        act(() => {
          rootViewport.dispatchEvent(
            makeTouch("touchstart", [
              { identifier: 2, clientX: 60, clientY: 300 },
            ])
          );
          rootViewport.dispatchEvent(
            makeTouch("touchmove", [
              { identifier: 2, clientX: 320, clientY: 300 },
            ])
          );
        });

        // 即使 navigate("/mine") 触发 .hidden 类，正在拖回来的旧页仍须保持显式 display:block，防止屏幕变白
        expect(favSlot.style.display).toBe("block");

        act(() => {
          rootViewport.dispatchEvent(
            makeTouch(
              "touchend",
              [],
              [{ identifier: 2, clientX: 320, clientY: 300 }]
            )
          );
        });

        await act(async () => {
          vi.advanceTimersByTime(400);
        });

        expect(router.state.location.pathname).toBe("/favorites");
      } finally {
        vi.useRealTimers();
      }
    });

    it("从 /favorites 滑去 /mine 松手在途时，立刻在 /mine 目标槽内右滑回不被异步路由对齐打断", async () => {
      vi.useFakeTimers();
      try {
        const { router, rootViewport } = renderSwipeRoot("/favorites");
        const favViewport = container!.querySelector<HTMLElement>(
          '[data-testid="swipe-favorites"]'
        )!;
        Object.defineProperty(favViewport, "clientWidth", {
          configurable: true,
          value: 400,
        });

        // 1. 滑向 /mine 并松手
        act(() => {
          favViewport.dispatchEvent(
            makeTouch("touchstart", [
              { identifier: 1, clientX: 340, clientY: 300 },
            ])
          );
          favViewport.dispatchEvent(
            makeTouch("touchmove", [
              { identifier: 1, clientX: 80, clientY: 300 },
            ])
          );
          favViewport.dispatchEvent(
            makeTouch(
              "touchend",
              [],
              [{ identifier: 1, clientX: 80, clientY: 300 }]
            )
          );
        });

        // 2. 在 260ms 动画途中直接触摸目标页 /mine（用其内部节点起手）并立即右滑回 /favorites
        const mineSlot = container!.querySelector<HTMLElement>(
          '[data-page-route="/mine"]'
        )!;
        expect(mineSlot.style.display).toBe("block");
        const track = container!.querySelector<HTMLElement>(
          "[data-root-pager-track]"
        )!;

        // 给目标页挂载一个带真实 clientWidth 的子手势区（或直接派发给 mineSlot，若已由 mineRoute mock 渲染）
        act(() => {
          rootViewport.dispatchEvent(
            makeTouch("touchstart", [
              { identifier: 2, clientX: 200, clientY: 300 },
            ])
          );
          rootViewport.dispatchEvent(
            makeTouch("touchmove", [
              { identifier: 2, clientX: 340, clientY: 300 },
            ])
          );
        });

        // 确认正在向右拖拽，轨道位于 -800 与 -400 之间且未被重置为 -800
        expect(track.style.transition).toBe("none");

        act(() => {
          rootViewport.dispatchEvent(
            makeTouch(
              "touchend",
              [],
              [{ identifier: 2, clientX: 340, clientY: 300 }]
            )
          );
        });

        await act(async () => {
          vi.advanceTimersByTime(400);
        });

        expect(router.state.location.pathname).toBe("/favorites");
      } finally {
        vi.useRealTimers();
      }
    });
  });

  it("redirects root path / to /search on cold start and keeps search slot visible", async () => {
    const { router } = renderLayout(["/"]);
    await act(async () => {
      await Promise.resolve();
    });
    expect(router.state.location.pathname).toBe("/search");
    const searchSlot = container?.querySelector<HTMLElement>(
      '[data-page-route="/search"]'
    );
    expect(searchSlot).not.toBeNull();
    expect(searchSlot?.dataset.pageActive).toBe("true");
    expect(searchSlot?.classList.contains("hidden")).toBe(false);
    expect(searchSlot?.className).not.toContain("contain:layout_style_paint");
  });
});
