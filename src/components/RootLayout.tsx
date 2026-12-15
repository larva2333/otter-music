import {
  useLocation,
  useNavigate,
  useNavigationType,
  useOutlet,
} from "react-router-dom";
import { MusicLayout } from "@/components/MusicLayout";
import { MusicNowPlayingBar } from "@/components/MusicNowPlayingBar";
import { MusicTabBar } from "@/components/MusicTabBar";
import { GlobalMusicPlayer } from "@/components/GlobalMusicPlayer";
import { CastVolumeHud } from "@/components/CastVolumeHud";
import { ConfirmDialogHost } from "@/components/ui/confirm-dialog";
import { useMusicStore } from "@/store/music-store";
import { useAppStore } from "@/store/app-store";
import { cn } from "@/lib/utils";
import { useShallow } from "zustand/react/shallow";
import { useExitLayer } from "@/hooks/useExitLayer";
import { useTapTopToScrollTop } from "@/hooks/useTapTopToScrollTop";
import { useGestureNav } from "@/hooks/useGestureNav";
import { useScrollRestoration } from "@/hooks/useScrollRestoration";
import {
  AXIS_LOCK_DISTANCE,
  clampEdgeOffset,
  findTouchById,
  isDragSelecting,
  isInsideNowPlayingSwipeGuard,
  isTextInputTarget,
  lockAxis,
} from "@/hooks/gesture-axis";
import {
  FLING_DISTANCE,
  FLING_DURATION,
  SWIPE_THRESHOLD,
  readTranslateX,
} from "@/hooks/use-pager-swipe";
import {
  saveScrollPositions,
  restoreScrollPositions,
  trackScrollPosition,
  markRootScrollTracked,
} from "@/lib/scroll-snapshot";
import {
  ROOT_TAB_ORDER,
  ROOT_TAB_TO_PATH,
  RootPagerContext,
  resolveRootNeighborPath,
  type RootPagerContextValue,
  type RootTabAligner,
  type RootTabId,
  type RootTabPath,
} from "@/hooks/use-root-pager";
import {
  SearchRoute,
  FavoritesRoute,
  MineRoute,
  SettingsRoute,
} from "@/routes/RouteWrappers";
import { App as CapacitorApp } from "@capacitor/app";
import {
  useEffect,
  useLayoutEffect,
  useCallback,
  useRef,
  useState,
  lazy,
  Suspense,
  useMemo,
  type ReactNode,
} from "react";
import { IS_NATIVE } from "@/lib/api/config";

const FullScreenPlayer = lazy(() =>
  import("@/components/FullScreenPlayer").then((m) => ({
    default: m.FullScreenPlayer,
  }))
);

const ROOT_TAB_PATHS = [
  "/",
  "/search",
  "/favorites",
  "/mine",
  "/settings",
] as const;

/** 根轨道滑动提交后的平滑落位时长（ms） */
const ROOT_SETTLE_MS = 260;
const ROOT_SETTLE_EASING = "cubic-bezier(0.32, 0.72, 0, 1)";
/** 空闲预挂载相邻根页面的延迟（ms） */
const PREMOUNT_IDLE_MS = 100;

/**
 * 通知栏点击时原生 contentIntent 带的深链（见 MediaSessionPlugin#buildContentIntent）。
 * 命中就展开全屏播放器，而不是停在用户上次停留的页面。
 */
const OPEN_PLAYER_URL = "ottermusic://player";

/**
 * 按系统返回键时直接最小化 App 的路径。
 * 设置虽然也是底部 tab，但视觉上是从「我的」下去的二级页，
 * 返回应该是回上一级，而不是退出应用。
 */
const BACK_MINIMIZE_PATHS = ["/", "/search", "/favorites", "/mine"] as const;

/**
 * 冷启动的落地页（第一个 tab「发现」）。
 * 由路由 "/" 的 <Navigate> 负责：进程被回收后重新打开，从首页开始；
 * 热启动（最小化后再进来）保持原页面，不做跳转。
 */
const HOME_PATH = "/search";

function isRootTabPathname(path: string) {
  return ROOT_TAB_PATHS.includes(path as (typeof ROOT_TAB_PATHS)[number]);
}

function asRootTabOrderPath(path: string): RootTabPath | null {
  const normalized = path === "/" ? "/search" : path;
  return ROOT_TAB_ORDER.includes(normalized as RootTabPath)
    ? (normalized as RootTabPath)
    : null;
}

const PATH_TO_ROOT_TAB: Record<RootTabPath, RootTabId> = {
  "/search": "search",
  "/favorites": "favorites",
  "/mine": "mine",
  "/settings": "settings",
};

function renderDefaultRootTab(path: RootTabPath): ReactNode {
  switch (path) {
    case "/search":
      return <SearchRoute />;
    case "/favorites":
      return <FavoritesRoute />;
    case "/mine":
      return <MineRoute />;
    case "/settings":
      return <SettingsRoute />;
  }
}

export function RootLayout() {
  const location = useLocation();
  const navigate = useNavigate();
  const navigationType = useNavigationType();
  const { isFullScreenPlayer, setIsFullScreenPlayer: setStoreFullScreen } =
    useMusicStore(
      useShallow((state) => ({
        isFullScreenPlayer: state.isFullScreenPlayer,
        setIsFullScreenPlayer: state.setIsFullScreenPlayer,
      }))
    );
  const { handleExit: handleExitLayer, push, pop } = useExitLayer();

  // 点顶栏 / 点系统状态栏回到滚动区顶部。
  useTapTopToScrollTop();

  const isTab = isRootTabPathname(location.pathname);

  // 二级页（歌单详情 / 搜索结果等）播放条贴底，隐藏系统手势条防误触切屏；
  // 回到 tab 页恢复。沉浸 sticky：边缘上滑仍可临时唤出。
  useGestureNav(!isTab);

  // 二级页返回时恢复列表位置；根 tab 页本身保活，由 scroll-snapshot 单帧还原，
  // 不在这里跑 30 帧 rAF 循环抢占滑动帧率。
  useScrollRestoration(location.pathname, navigationType, false, !isTab);

  // Back Button Logic
  const locationRef = useRef(location);

  useEffect(() => {
    locationRef.current = location;
  }, [location]);

  useEffect(() => {
    if (!isFullScreenPlayer) return;
    const id = push({
      close: () => setStoreFullScreen(false),
    });
    return () => {
      pop(id);
    };
  }, [isFullScreenPlayer, setStoreFullScreen, push, pop]);

  useEffect(() => {
    if (!IS_NATIVE) return;

    const cleanups: Array<() => void> = [];

    const openPlayerIfMatched = (url?: string | null) => {
      if (!url || !url.startsWith(OPEN_PLAYER_URL)) return;

      const openIfHasQueue = () => {
        if (useMusicStore.getState().queue.length === 0) return;
        setStoreFullScreen(true);
      };

      if (useMusicStore.persist.hasHydrated()) {
        openIfHasQueue();
        return;
      }
      const unsubscribe = useMusicStore.persist.onFinishHydration(() => {
        unsubscribe();
        openIfHasQueue();
      });
      cleanups.push(unsubscribe);
    };

    CapacitorApp.getLaunchUrl()
      .then((result) => openPlayerIfMatched(result?.url))
      .catch(() => undefined);

    const listener = CapacitorApp.addListener("appUrlOpen", (data) =>
      openPlayerIfMatched(data.url)
    );

    return () => {
      cleanups.forEach((fn) => fn());
      listener.then((l) => l.remove());
    };
  }, [setStoreFullScreen]);

  const shouldMinimizeOnBack = useCallback((path: string) => {
    return BACK_MINIMIZE_PATHS.includes(
      path as (typeof BACK_MINIMIZE_PATHS)[number]
    );
  }, []);

  const handleBackAction = useCallback(async () => {
    if (handleExitLayer()) return;

    const path = locationRef.current.pathname;

    if (shouldMinimizeOnBack(path)) {
      if (IS_NATIVE) {
        await CapacitorApp.minimizeApp();
      }
      return;
    }

    const historyIndex = window.history.state?.idx;
    if (typeof historyIndex === "number" && historyIndex > 0) {
      navigate(-1);
      return;
    }

    navigate(HOME_PATH, { replace: true });
  }, [handleExitLayer, shouldMinimizeOnBack, navigate]);

  useEffect(() => {
    if (!IS_NATIVE) return;

    const listener = CapacitorApp.addListener("backButton", handleBackAction);

    return () => {
      listener.then((l) => l.remove());
    };
  }, [handleBackAction]);

  useEffect(() => {
    if (IS_NATIVE) return;

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;

      const handled = handleExitLayer();
      if (handled) {
        e.preventDefault();
        e.stopPropagation();
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [handleExitLayer]);

  const hasCurrentTrack = useMusicStore(
    (s) => s.queue.length > 0 && s.currentIndex >= 0
  );

  // 根 tab 间切换的进入动画（仅在点击底部 TabBar 等非跟手滑动触发时播放）
  const pageAnimClass = useMemo(() => {
    if (location.pathname === "/settings") return "";
    const state = location.state as {
      pageDir?: string;
      fromSwipe?: boolean;
    } | null;
    if (state?.fromSwipe) return "";
    if (state?.pageDir === "forward") return "page-enter-forward";
    if (state?.pageDir === "back") return "page-enter-back";
    return "";
    // 故意只依赖 pathname：同路径 replace 导航不应触发动画重播
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [location.pathname]);

  /* ---------------- 根 tab 保活与横向联动轨道 ---------------- */
  const outlet = useOutlet();
  const tabPagesRef = useRef<Map<RootTabPath, ReactNode>>(new Map());
  const activeTabPath = asRootTabOrderPath(location.pathname);
  const [lastTabPath, setLastTabPath] = useState<RootTabPath>(
    activeTabPath ?? "/search"
  );
  if (activeTabPath && lastTabPath !== activeTabPath) {
    setLastTabPath(activeTabPath);
  }
  useEffect(() => {
    if (location.pathname === "/") {
      navigate(HOME_PATH, { replace: true });
    }
  }, [location.pathname, navigate]);

  useEffect(() => {
    if (activeTabPath && outlet) {
      tabPagesRef.current.set(activeTabPath, outlet);
    }
  }, [activeTabPath, outlet]);
  const currentTabPath = activeTabPath ?? lastTabPath;
  const currentTabPathRef = useRef(currentTabPath);
  currentTabPathRef.current = currentTabPath;
  const activeTabPathRef = useRef<RootTabPath | null>(activeTabPath);
  activeTabPathRef.current = activeTabPath;
  const currentTabIndex = Math.max(0, ROOT_TAB_ORDER.indexOf(currentTabPath));
  const currentTabIndexRef = useRef(currentTabIndex);
  currentTabIndexRef.current = currentTabIndex;

  // 已挂载过的根 tab 集合（初始仅包含当前路由，避免冷启动卡顿）
  const [mountedTabs, setMountedTabs] = useState<Set<RootTabPath>>(
    () => new Set<RootTabPath>(activeTabPath ? [activeTabPath] : [])
  );
  if (activeTabPath && !mountedTabs.has(activeTabPath)) {
    setMountedTabs((prev) => new Set(prev).add(activeTabPath));
  }

  // 空闲时预挂载当前页的左右直接相邻根页，确保首次滑动即真实呈现相邻内容；
  // 通过 PREMOUNT_IDLE_MS + requestIdleCallback 调度，不抢占当前页切换动画。
  useEffect(() => {
    if (!activeTabPath) return;
    const idx = ROOT_TAB_ORDER.indexOf(activeTabPath);
    const neighbors = [ROOT_TAB_ORDER[idx - 1], ROOT_TAB_ORDER[idx + 1]].filter(
      (p): p is RootTabPath => Boolean(p)
    );
    if (neighbors.every((p) => mountedTabs.has(p))) return;

    const mountNeighbors = () => {
      setMountedTabs((prev) => {
        if (neighbors.every((p) => prev.has(p))) return prev;
        const next = new Set(prev);
        neighbors.forEach((p) => next.add(p));
        return next;
      });
    };

    const win = window as Window & {
      requestIdleCallback?: (
        cb: () => void,
        opts?: { timeout: number }
      ) => number;
      cancelIdleCallback?: (id: number) => void;
    };
    if (!neighbors.every((p) => mountedTabs.has(p))) {
      if (typeof win.requestIdleCallback === "function") {
        const idleId = win.requestIdleCallback(mountNeighbors, {
          timeout: PREMOUNT_IDLE_MS,
        });
        return () => win.cancelIdleCallback?.(idleId);
      }
      const timer = window.setTimeout(mountNeighbors, PREMOUNT_IDLE_MS);
      return () => window.clearTimeout(timer);
    }

    // 直接邻居就绪后，在后台静默挂载剩余远端根页（保持 display:none 不展开），
    // 确保连续高速横扫多页时滑动首帧不再触发整页 React 挂载
    if (ROOT_TAB_ORDER.every((p) => mountedTabs.has(p))) return;
    const mountRest = () => {
      if (
        draggingRef.current ||
        pendingCommitRef.current ||
        rootTouchHoldingRef.current
      ) {
        return;
      }
      setMountedTabs((prev) => {
        if (ROOT_TAB_ORDER.every((p) => prev.has(p))) return prev;
        const next = new Set(prev);
        ROOT_TAB_ORDER.forEach((p) => next.add(p));
        return next;
      });
    };
    if (typeof win.requestIdleCallback === "function") {
      const idleId = win.requestIdleCallback(mountRest, { timeout: 280 });
      return () => win.cancelIdleCallback?.(idleId);
    }
    const timer = window.setTimeout(mountRest, 280);
    return () => window.clearTimeout(timer);
  }, [activeTabPath, mountedTabs]);

  const rootViewportRef = useRef<HTMLDivElement>(null);
  const rootTrackRef = useRef<HTMLDivElement>(null);
  const slotRefs = useRef<Partial<Record<RootTabPath, HTMLDivElement | null>>>(
    {}
  );
  const shieldRefs = useRef<
    Partial<Record<RootTabPath, HTMLDivElement | null>>
  >({});
  // 记录用户主动访问过的根 Tab：切走后保持 display:block + visibility:hidden 保活布局与列表测量，
  // 再次点底栏切回时免于从 display:none 全量重建重测。
  const visitedRootTabsRef = useRef<Set<RootTabPath>>(
    new Set(activeTabPath ? [activeTabPath] : [])
  );
  if (activeTabPath && !visitedRootTabsRef.current.has(activeTabPath)) {
    visitedRootTabsRef.current.add(activeTabPath);
  }
  const alignersRef = useRef<Partial<Record<RootTabPath, RootTabAligner>>>({});
  const alignedTargetRef = useRef<RootTabPath | null>(null);
  const draggingRef = useRef(false);
  const rootTouchHoldingRef = useRef(false);
  const relayActiveRef = useRef(false);
  const lastDragDirRef = useRef<-1 | 0 | 1>(0);
  const widthRef = useRef(0);
  const animatingUntilRef = useRef(0);
  const settleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingCommitRef = useRef<{
    target: RootTabPath;
    dir: "next" | "prev";
  } | null>(null);

  const settleCleanupRef = useRef<(() => void) | null>(null);

  const clearSettleTimer = useCallback(() => {
    if (settleTimerRef.current !== null) {
      clearTimeout(settleTimerRef.current);
      settleTimerRef.current = null;
    }
    if (settleCleanupRef.current) {
      settleCleanupRef.current();
      settleCleanupRef.current = null;
    }
  }, []);

  const getViewportWidth = useCallback(() => {
    const w =
      widthRef.current ||
      rootViewportRef.current?.clientWidth ||
      window.innerWidth ||
      0;
    if (w) widthRef.current = w;
    return w;
  }, []);

  // 通过独立无子节点护盾遮罩控制槽位可交互性，
  // 彻底避免修改继承属性 pointer-events 时触发全页 1700+ 子节点样式重算。
  const setSlotInteractive = useCallback(
    (path: RootTabPath, interactive: boolean) => {
      const shield = shieldRefs.current[path];
      if (!shield) return;
      const targetDisplay = interactive ? "none" : "block";
      if (shield.style.display !== targetDisplay) {
        shield.style.display = targetDisplay;
      }
    },
    []
  );

  // 将非激活的根槽位用 display:none 移出渲染/绘制树，仅在拖动或过渡露出时临时打开，
  // 同时用 scroll-snapshot 保存/还原各槽位内部的 scrollTop，兼顾极高帧率与滚动保活。
  const showSlotTemporarily = useCallback(
    (path: RootTabPath) => {
      const el = slotRefs.current[path];
      if (!el) return;
      const wasHidden = el.classList.contains("hidden");
      // 即使路由尚未切走（尚未挂上 .hidden），也要提前显式写入 display:block，
      // 防止紧接着异步 navigate commit 加上 .hidden 时页面瞬间变白消失
      if (el.style.display !== "block") {
        el.style.display = "block";
        if (wasHidden) restoreScrollPositions(el);
      }
      if (el.style.visibility !== "visible") el.style.visibility = "visible";
      setSlotInteractive(path, true);
    },
    [setSlotInteractive]
  );

  // 后台预热相邻槽位：保持 display:block + visibility:visible + 遮罩护盾开启
  // （由外层 rootViewport 的 overflow-hidden 裁剪），提前跑完虚拟列表测量与 GPU 光栅化，
  // 滑动露出时 0 重排、0 首次光栅化掉帧、0 继承样式重算。
  const warmSlotHidden = useCallback(
    (path: RootTabPath) => {
      // 绝不覆盖当前激活页、正在滑动或即将切换落位的目标页，防止误锁死交互
      if (
        draggingRef.current ||
        path === currentTabPathRef.current ||
        pendingCommitRef.current?.target === path
      ) {
        return;
      }
      const el = slotRefs.current[path];
      if (!el) return;
      if (el.classList.contains("hidden") && el.style.display !== "block") {
        el.style.display = "block";
        restoreScrollPositions(el);
      }
      if (el.style.visibility !== "visible") el.style.visibility = "visible";
      setSlotInteractive(path, false);
    },
    [setSlotInteractive]
  );

  const resetSlotVisibilities = useCallback(
    (keepPath: RootTabPath) => {
      const keepIdx = ROOT_TAB_ORDER.indexOf(keepPath);
      for (let i = 0; i < ROOT_TAB_ORDER.length; i++) {
        const path = ROOT_TAB_ORDER[i];
        if (path === keepPath) continue;
        const el = slotRefs.current[path];
        if (!el) continue;

        const isNeighbor = keepIdx !== -1 && Math.abs(i - keepIdx) === 1;
        if (isNeighbor && el.style.display === "block") {
          // 直接相邻页若已展开，保持后台预热态，避免切页后反复 display:none <-> block 震荡重排
          if (el.style.visibility !== "visible")
            el.style.visibility = "visible";
          setSlotInteractive(path, false);
          continue;
        }

        if (visitedRootTabsRef.current.has(path)) {
          // 已主动打开过的页面保留 display:block + visibility:visible（由 rootViewport overflow-hidden 裁剪在屏外），
          // 仅用独立护盾隔绝点击，避免切换继承属性触发千节点重算/断触。
          if (el.style.display !== "block") el.style.display = "block";
          if (el.style.visibility !== "visible")
            el.style.visibility = "visible";
          setSlotInteractive(path, false);
          continue;
        }

        if (el.style.display || el.style.visibility) {
          saveScrollPositions(el);
          el.style.display = "";
          el.style.visibility = "";
        }
        const shield = shieldRefs.current[path];
        if (shield && shield.style.display !== "") {
          shield.style.display = "";
        }
      }
    },
    [setSlotInteractive]
  );

  const applyRootTrack = useCallback((offset: number, animate: boolean) => {
    const track = rootTrackRef.current;
    if (!track) return;
    animatingUntilRef.current = animate ? Date.now() + ROOT_SETTLE_MS : 0;
    track.style.transition = animate
      ? `transform ${ROOT_SETTLE_MS}ms ${ROOT_SETTLE_EASING}`
      : "none";
    track.style.transform = `translate3d(${offset}px, 0, 0)`;
  }, []);

  const flushPendingCommit = useCallback(() => {
    const pending = pendingCommitRef.current;
    if (!pending) return;
    pendingCommitRef.current = null;
    clearSettleTimer();
    if (alignedTargetRef.current === pending.target) {
      alignersRef.current[pending.target]?.commitAlign();
      alignedTargetRef.current = null;
    }
    if (pending.target === "/settings") {
      useAppStore.getState().autoOpenUpdateDialogOnce();
    }
    navigate(pending.target, {
      state: {
        pageDir: pending.dir === "next" ? "forward" : "back",
        fromSwipe: true,
      },
    });
  }, [clearSettleTimer, navigate]);

  // 路由切换或从二级页返回根页时，同步对齐根轨道并还原当前槽位滚动位置
  const prevIsTabRef = useRef(isTab);
  const prevTabPathRef = useRef<RootTabPath>(currentTabPath);
  useLayoutEffect(() => {
    const wasTab = prevIsTabRef.current;
    const prevPath = prevTabPathRef.current;
    prevIsTabRef.current = isTab;
    prevTabPathRef.current = currentTabPath;

    if (wasTab && !isTab) {
      saveScrollPositions(slotRefs.current[prevPath]);
      return;
    }
    if (!isTab) return;

    if (!wasTab || prevPath !== currentTabPath) {
      if (prevPath !== currentTabPath) {
        saveScrollPositions(slotRefs.current[prevPath]);
      }
      restoreScrollPositions(slotRefs.current[currentTabPath]);
    }

    const viewport = rootViewportRef.current;
    const track = rootTrackRef.current;
    if (!viewport || !track) return;

    const width = viewport.clientWidth || window.innerWidth;
    if (!width) return;
    widthRef.current = width;

    const isFromSwipe = Boolean(
      (location.state as { fromSwipe?: boolean } | null)?.fromSwipe
    );
    if (isFromSwipe) {
      if (
        draggingRef.current ||
        rootTouchHoldingRef.current ||
        relayActiveRef.current ||
        pendingCommitRef.current !== null
      ) {
        // 新一轮触摸/滑动或更新的切页过渡已接管轨道：只保底确认新老过渡页可见不白屏，绝不重置位置
        const activeEl = slotRefs.current[currentTabPath];
        if (activeEl) {
          if (activeEl.style.display !== "block")
            activeEl.style.display = "block";
          if (activeEl.style.visibility !== "visible")
            activeEl.style.visibility = "visible";
          setSlotInteractive(currentTabPath, true);
        }
        if (prevPath !== currentTabPath) {
          const prevEl = slotRefs.current[prevPath];
          if (prevEl && prevEl.style.display !== "block") {
            prevEl.style.display = "block";
          }
        }
        return;
      }
    } else {
      pendingCommitRef.current = null;
      draggingRef.current = false;
      rootTouchHoldingRef.current = false;
      relayActiveRef.current = false;
    }

    clearSettleTimer();
    if (!isFromSwipe && alignedTargetRef.current) {
      // 点击底部 TabBar 等非滑动导航切走前，恢复曾为滑动预热对齐的后台页状态
      const aligned = alignedTargetRef.current;
      alignedTargetRef.current = null;
      if (aligned !== currentTabPath) {
        alignersRef.current[aligned]?.cancelAlign();
      } else {
        alignersRef.current[aligned]?.cancelAlign();
      }
    }
    resetSlotVisibilities(currentTabPath);
    const activeEl = slotRefs.current[currentTabPath];
    if (activeEl) {
      activeEl.style.display = "";
      activeEl.style.visibility = "";
    }
    const activeShield = shieldRefs.current[currentTabPath];
    if (activeShield && activeShield.style.display !== "") {
      activeShield.style.display = "";
    }
    applyRootTrack(-currentTabIndex * width, false);
  }, [
    isTab,
    currentTabIndex,
    currentTabPath,
    location.state,
    applyRootTrack,
    clearSettleTimer,
    resetSlotVisibilities,
    setSlotInteractive,
  ]);

  // 进入根页后空闲预热：在后台把直接相邻的音乐根页提前展开（不主动偷改子 Tab），侧滑瞬间 0 卡顿。
  useEffect(() => {
    if (!isTab || !activeTabPath) return;

    const timer = window.setTimeout(() => {
      if (draggingRef.current || pendingCommitRef.current) return;
      if (activeTabPath === "/settings") {
        if (mountedTabs.has("/mine")) {
          warmSlotHidden("/mine");
        }
      } else if (activeTabPath === "/mine") {
        if (mountedTabs.has("/favorites")) {
          warmSlotHidden("/favorites");
        }
        // /settings 只预挂载在 display:none 下，保持 style.display === "" 不提前强迫全量排版
      } else if (activeTabPath === "/favorites") {
        if (mountedTabs.has("/mine")) {
          warmSlotHidden("/mine");
        }
        if (mountedTabs.has("/search")) {
          warmSlotHidden("/search");
        }
      } else if (activeTabPath === "/search") {
        if (mountedTabs.has("/favorites")) {
          warmSlotHidden("/favorites");
        }
      }
    }, 180);
    return () => window.clearTimeout(timer);
  }, [isTab, activeTabPath, mountedTabs, warmSlotHidden]);

  // 捕获阶段被动记录各根槽位内实际滚动过的容器位置，切页前 saveScrollPositions 无需扫描 DOM
  useEffect(() => {
    const viewport = rootViewportRef.current;
    if (!viewport) return;
    const onScrollCapture = (e: Event) => {
      const target = e.target;
      if (!(target instanceof HTMLElement)) return;
      const slot = target.closest<HTMLElement>("[data-page-route]");
      if (slot) trackScrollPosition(slot, target);
    };
    viewport.addEventListener("scroll", onScrollCapture, {
      capture: true,
      passive: true,
    });
    return () =>
      viewport.removeEventListener("scroll", onScrollCapture, {
        capture: true,
      });
  }, []);

  useLayoutEffect(() => {
    if (!isTab) return;
    const viewport = rootViewportRef.current;
    if (!viewport || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      if (
        draggingRef.current ||
        rootTouchHoldingRef.current ||
        relayActiveRef.current
      )
        return;
      const width = viewport.clientWidth || window.innerWidth;
      if (!width) return;
      widthRef.current = width;
      applyRootTrack(-currentTabIndexRef.current * width, false);
    });
    observer.observe(viewport);
    return () => observer.disconnect();
  }, [isTab, applyRootTrack]);

  useEffect(() => clearSettleTimer, [clearSettleTimer]);

  const rootPagerValue = useMemo<RootPagerContextValue>(
    () => ({
      activePath: activeTabPath,
      canSlideEdge: (fromTab, dir) =>
        resolveRootNeighborPath(fromTab, dir) !== null,
      getViewportWidth,
      prepareEdgeNeighbor: (fromTab, dir) => {
        flushPendingCommit();
        const target = resolveRootNeighborPath(fromTab, dir);
        if (!target) return null;

        clearSettleTimer();
        if (alignedTargetRef.current && alignedTargetRef.current !== target) {
          alignersRef.current[alignedTargetRef.current]?.cancelAlign();
          alignedTargetRef.current = null;
        }

        setMountedTabs((prev) =>
          prev.has(target) ? prev : new Set(prev).add(target)
        );
        showSlotTemporarily(target);

        const alignEdge = dir === "next" ? "start" : "end";
        if (alignedTargetRef.current !== target) {
          alignedTargetRef.current = target;
          alignersRef.current[target]?.previewAlign(alignEdge);
        }
        return target;
      },
      dragRootBy: (deltaX) => {
        clearSettleTimer();
        rootTouchHoldingRef.current = false;
        const dir: -1 | 0 | 1 = deltaX < 0 ? 1 : deltaX > 0 ? -1 : 0;
        const wasDragging = draggingRef.current;
        draggingRef.current = true;
        const width = getViewportWidth();
        const tabIdx = currentTabIndexRef.current;
        // 只在起手或拖动方向翻转时展开对应邻近槽位，避免每次 touchmove 重复操作 DOM 样式
        if (!wasDragging || dir !== lastDragDirRef.current) {
          lastDragDirRef.current = dir;
          const fromPath = ROOT_TAB_ORDER[tabIdx];
          if (dir === 1) {
            const next = ROOT_TAB_ORDER[tabIdx + 1];
            if (next) showSlotTemporarily(next);
          } else if (dir === -1) {
            const prev = ROOT_TAB_ORDER[tabIdx - 1];
            if (prev) showSlotTemporarily(prev);
          }
          if (fromPath) showSlotTemporarily(fromPath);
        }
        applyRootTrack(-tabIdx * width + deltaX, false);
      },
      getRootDragOffset: () => {
        const track = rootTrackRef.current;
        const width = getViewportWidth();
        if (pendingCommitRef.current) {
          const target = pendingCommitRef.current.target;
          const targetIdx = ROOT_TAB_ORDER.indexOf(target);
          const currentX = track ? readTranslateX(track) : -targetIdx * width;
          // 同步将逻辑基线推进到 pending 目标并冻住在途过渡，
          // 防止 navigate 异步 commit 期间继续沿用旧页索引计算或被 useLayoutEffect 拉回
          if (track) applyRootTrack(currentX, false);
          currentTabPathRef.current = target;
          currentTabIndexRef.current = targetIdx;
          activeTabPathRef.current = target;
          rootTouchHoldingRef.current = true;
          flushPendingCommit();
          return track ? currentX + targetIdx * width : 0;
        }
        if (!track || Date.now() >= animatingUntilRef.current) return 0;
        const currentX = readTranslateX(track);
        // 在 touchstart 即时冻住在途回弹/过渡动画，防止锁轴等待期间轨道继续移动导致跳变抖动
        applyRootTrack(currentX, false);
        rootTouchHoldingRef.current = true;
        return currentX + currentTabIndexRef.current * width;
      },
      warmEdgeNeighbor: (fromTab, dir) => {
        if (draggingRef.current || pendingCommitRef.current) return;
        const target = resolveRootNeighborPath(fromTab, dir);
        if (!target || target === currentTabPathRef.current) return;
        setMountedTabs((prev) =>
          prev.has(target) ? prev : new Set(prev).add(target)
        );
        warmSlotHidden(target);
      },
      cancelRootDrag: (animate) => {
        rootTouchHoldingRef.current = false;
        draggingRef.current = false;
        lastDragDirRef.current = 0;
        clearSettleTimer();
        const width = getViewportWidth();
        const tabPath = currentTabPathRef.current;
        const tabIdx = currentTabIndexRef.current;
        applyRootTrack(-tabIdx * width, animate);
        const aligned = alignedTargetRef.current;
        alignedTargetRef.current = null;
        if (animate) {
          settleTimerRef.current = setTimeout(() => {
            settleTimerRef.current = null;
            if (rootTrackRef.current)
              rootTrackRef.current.style.transition = "none";
            resetSlotVisibilities(tabPath);
            if (aligned) alignersRef.current[aligned]?.cancelAlign();
          }, ROOT_SETTLE_MS + 20);
        } else {
          resetSlotVisibilities(tabPath);
          if (aligned) alignersRef.current[aligned]?.cancelAlign();
        }
      },
      commitRootEdge: (fromTab: RootTabId, dir) => {
        rootTouchHoldingRef.current = false;
        draggingRef.current = false;
        lastDragDirRef.current = 0;
        const target = resolveRootNeighborPath(fromTab, dir);
        if (!target) return;
        const targetIndex = ROOT_TAB_ORDER.indexOf(target);
        const width = getViewportWidth();

        const fromPath = ROOT_TAB_TO_PATH[fromTab];
        showSlotTemporarily(target);
        // 松手切走即用护盾遮住退场槽位并显式保活其 display:block：
        // 既杜绝旧页错接反滑或滑出变白，又避免改 pointer-events 触发全页千节点重算
        for (const path of ROOT_TAB_ORDER) {
          if (path === target) continue;
          const slot = slotRefs.current[path];
          if (path === fromPath && slot) {
            if (slot.style.display !== "block") slot.style.display = "block";
            if (slot.style.visibility !== "visible")
              slot.style.visibility = "visible";
          }
          setSlotInteractive(path, false);
        }
        clearSettleTimer();
        pendingCommitRef.current = { target, dir };
        // 先在纯 GPU 合成层跑完 260ms 滑行过渡，等 transitionend 真正到达终点后再切换路由，避免提前截断最后一帧
        applyRootTrack(-targetIndex * width, true);
        const track = rootTrackRef.current;
        const finish = () => {
          clearSettleTimer();
          if (rootTrackRef.current) {
            rootTrackRef.current.style.transition = "none";
          }
          flushPendingCommit();
        };
        if (track) {
          const onTransitionEnd = (e: TransitionEvent) => {
            if (e.target !== track || e.propertyName !== "transform") return;
            finish();
          };
          track.addEventListener("transitionend", onTransitionEnd);
          settleCleanupRef.current = () => {
            track.removeEventListener("transitionend", onTransitionEnd);
          };
        }
        settleTimerRef.current = setTimeout(finish, ROOT_SETTLE_MS + 60);
      },
      registerAligner: (path, aligner) => {
        alignersRef.current[path] = aligner;
        return () => {
          if (alignersRef.current[path] === aligner) {
            delete alignersRef.current[path];
          }
        };
      },
    }),
    [
      activeTabPath,
      currentTabIndex,
      currentTabPath,
      getViewportWidth,
      clearSettleTimer,
      showSlotTemporarily,
      warmSlotHidden,
      resetSlotVisibilities,
      setSlotInteractive,
      applyRootTrack,
      flushPendingCommit,
    ]
  );

  const rootPagerRef = useRef(rootPagerValue);
  rootPagerRef.current = rootPagerValue;

  // 在途动画跨边界接力：当页面 A 滑向 B 的 260ms 过渡期间，A 已禁用指针；
  // 若用户立刻触摸屏幕上尚未滑出的 A 区域，事件穿透到根视口后由此兜底接力拖动，确保随时可立刻滑回。
  useEffect(() => {
    if (!isTab) return;
    const viewport = rootViewportRef.current;
    if (!viewport) return;

    let tracking = false;
    let activeTouchId: number | null = null;
    let axis: "none" | "x" | "y" = "none";
    let startX = 0;
    let startY = 0;
    let lastClientX = 0;
    let lockOriginDx = 0;
    let startAt = 0;
    let dragStartOffset = 0;
    let fromTab: RootTabId = "search";
    let preparedDir: "next" | "prev" | null = null;
    let activeDir: "next" | "prev" = "next";

    const resetRelay = (animateCancel: boolean) => {
      tracking = false;
      relayActiveRef.current = false;
      activeTouchId = null;
      preparedDir = null;
      if (animateCancel) {
        rootPagerRef.current.cancelRootDrag(true);
      }
    };

    const handleStart = (event: TouchEvent) => {
      if (isDragSelecting()) {
        if (tracking) resetRelay(true);
        return;
      }
      if (tracking) {
        if (
          axis === "x" &&
          event.touches.length > 1 &&
          findTouchById(event.touches, activeTouchId)
        ) {
          return;
        }
        resetRelay(axis === "x");
      }

      const pending = pendingCommitRef.current;
      const isAnimating = Date.now() < animatingUntilRef.current;
      if (!pending && !isAnimating) return;

      const targetPath = pending ? pending.target : currentTabPathRef.current;
      const targetSlot = slotRefs.current[targetPath];
      const rawTarget = event.target as Node | null;
      // 落点已位于当前目标页内部时，交由目标页自身的 usePagerSwipe 完整接管
      if (rawTarget && targetSlot && targetSlot.contains(rawTarget)) return;

      if (event.touches.length === 0) return;
      const touch =
        event.touches.length === 1
          ? event.touches[0]
          : (event.changedTouches[0] ?? event.touches[0]);
      const elTarget = (touch.target ?? event.target) as Element | null;
      if (
        isTextInputTarget(elTarget) ||
        isInsideNowPlayingSwipeGuard(touch.clientY, elTarget)
      ) {
        return;
      }

      fromTab = PATH_TO_ROOT_TAB[targetPath];
      dragStartOffset = rootPagerRef.current.getRootDragOffset();
      relayActiveRef.current = true;
      tracking = true;
      activeTouchId = touch.identifier;
      axis = "none";
      startX = touch.clientX;
      lastClientX = touch.clientX;
      startY = touch.clientY;
      lockOriginDx = 0;
      startAt = Date.now();
      preparedDir = null;
    };

    const handleMove = (event: TouchEvent) => {
      if (!tracking) return;
      if (isDragSelecting()) {
        resetRelay(true);
        return;
      }
      const touch =
        findTouchById(event.touches, activeTouchId) ??
        (event.touches.length === 1 ? event.touches[0] : null);
      if (!touch) {
        if (event.touches.length === 0) resetRelay(true);
        return;
      }
      lastClientX = touch.clientX;
      const dx = touch.clientX - startX;
      const dy = touch.clientY - startY;

      if (axis === "none") {
        axis = lockAxis(dx, dy);
        if (axis === "none") return;
        if (axis === "y") {
          resetRelay(true);
          return;
        }
        lockOriginDx =
          Math.sign(dx) * Math.min(Math.abs(dx), AXIS_LOCK_DISTANCE);
      }

      if (event.cancelable) event.preventDefault();

      const effectiveDx = dx - lockOriginDx;
      const dirStr: "next" | "prev" =
        (effectiveDx !== 0 ? effectiveDx : dx) < 0 ? "next" : "prev";
      activeDir = dirStr;

      const rp = rootPagerRef.current;
      if (rp.canSlideEdge(fromTab, dirStr)) {
        if (preparedDir !== dirStr) {
          preparedDir = dirStr;
          rp.prepareEdgeNeighbor(fromTab, dirStr);
        }
        const clampedOffset = clampEdgeOffset(
          dragStartOffset + effectiveDx,
          rp.canSlideEdge(fromTab, "prev"),
          rp.canSlideEdge(fromTab, "next")
        );
        rp.dragRootBy(clampedOffset);
      } else {
        rp.dragRootBy(0);
      }
    };

    const handleEnd = (event: TouchEvent) => {
      if (!tracking) return;
      const endedTouch = findTouchById(event.changedTouches, activeTouchId);
      if (!endedTouch && event.touches.length > 0) return;

      if (axis !== "x" && event.touches.length > 0) {
        const nextTouch = event.touches[0];
        activeTouchId = nextTouch.identifier;
        startX = nextTouch.clientX;
        lastClientX = nextTouch.clientX;
        startY = nextTouch.clientY;
        startAt = Date.now();
        lockOriginDx = 0;
        return;
      }

      if (axis !== "x") {
        resetRelay(true);
        return;
      }

      const touch = endedTouch ?? event.changedTouches[0];
      const dx = (touch ? touch.clientX : lastClientX) - startX;
      const duration = Date.now() - startAt;
      const passed =
        Math.abs(dx) >= SWIPE_THRESHOLD ||
        (duration < FLING_DURATION && Math.abs(dx) >= FLING_DISTANCE);

      const rp = rootPagerRef.current;
      const canSlide = rp.canSlideEdge(fromTab, activeDir);
      tracking = false;
      relayActiveRef.current = false;
      activeTouchId = null;

      if (canSlide && passed) {
        if (preparedDir !== activeDir) {
          rp.prepareEdgeNeighbor(fromTab, activeDir);
        }
        preparedDir = null;
        rp.commitRootEdge(fromTab, activeDir);
      } else {
        preparedDir = null;
        rp.cancelRootDrag(true);
      }
    };

    const handleCancel = (event: TouchEvent) => {
      if (!tracking) return;
      const canceledTouch = findTouchById(event.changedTouches, activeTouchId);
      if (!canceledTouch && event.touches.length > 0) return;
      resetRelay(true);
    };

    viewport.addEventListener("touchstart", handleStart, { passive: true });
    viewport.addEventListener("touchmove", handleMove, { passive: false });
    viewport.addEventListener("touchend", handleEnd, { passive: true });
    viewport.addEventListener("touchcancel", handleCancel, { passive: true });

    return () => {
      relayActiveRef.current = false;
      viewport.removeEventListener("touchstart", handleStart);
      viewport.removeEventListener("touchmove", handleMove);
      viewport.removeEventListener("touchend", handleEnd);
      viewport.removeEventListener("touchcancel", handleCancel);
    };
  }, [isTab]);

  return (
    <RootPagerContext.Provider value={rootPagerValue}>
      <MusicLayout
        hidePlayer={isFullScreenPlayer || !hasCurrentTrack}
        isTab={isTab}
        player={
          <MusicNowPlayingBar
            onOpenFullScreen={() => setStoreFullScreen(true)}
          />
        }
        tabBar={<MusicTabBar />}
      >
        {/* 根级 Tab 滑动轨道：处于二级页时整轨 hidden 保活 */}
        <div
          ref={rootViewportRef}
          data-root-pager-viewport
          className={cn(
            "relative h-full w-full overflow-hidden",
            !isTab && "hidden"
          )}
        >
          <div
            ref={rootTrackRef}
            data-root-pager-track
            className="flex h-full w-full will-change-transform"
          >
            {ROOT_TAB_ORDER.map((path, idx) => {
              const active = isTab && path === currentTabPath;
              const isMounted = mountedTabs.has(path);
              // 生产环境中 4 个根 Tab 与 renderDefaultRootTab 一一对应，始终复用同一组件实例，
              // 避免从预挂载组件切换成 Router outlet（RenderedRoute）时整棵树卸载重建。
              const useTestOutlet = Boolean(import.meta.env.VITEST);
              const content = isMounted
                ? useTestOutlet
                  ? path === activeTabPath && outlet
                    ? outlet
                    : (tabPagesRef.current.get(path) ??
                      renderDefaultRootTab(path))
                  : (tabPagesRef.current.get(path) ??
                    (() => {
                      const node = renderDefaultRootTab(path);
                      tabPagesRef.current.set(path, node);
                      return node;
                    })())
                : null;
              return (
                <div
                  key={path}
                  data-root-slot-shell={path}
                  className={cn(
                    "relative h-full w-full shrink-0",
                    // 滑动衔接时在相邻页面接缝处提供细微边界线与边缘阴影，
                    // 将两页区分为独立画布，避免不同高度的横线直接视觉碰撞
                    idx > 0 &&
                      "before:pointer-events-none before:absolute before:inset-y-0 before:-left-3 before:z-30 before:w-3 before:bg-gradient-to-l before:from-black/[0.06] before:to-transparent dark:before:from-black/30 after:pointer-events-none after:absolute after:inset-y-0 after:left-0 after:z-30 after:w-px after:bg-border/50"
                  )}
                >
                  <div
                    ref={(node) => {
                      slotRefs.current[path] = node;
                      markRootScrollTracked(node);
                    }}
                    data-page-route={path}
                    data-page-active={active ? "true" : "false"}
                    aria-hidden={!active || undefined}
                    className={cn(
                      "h-full w-full [contain:layout_style]",
                      !active && "hidden",
                      active && pageAnimClass
                    )}
                  >
                    {content}
                  </div>
                  <div
                    ref={(node) => {
                      shieldRefs.current[path] = node;
                    }}
                    aria-hidden="true"
                    data-root-slot-shield={path}
                    style={{ contain: "strict" }}
                    className={cn("absolute inset-0 z-30", active && "hidden")}
                  />
                </div>
              );
            })}
          </div>
        </div>

        {/* 二级页直接渲染在独立槽位中 */}
        {!isTab && outlet && (
          <div
            key={location.pathname}
            data-page-route={location.pathname}
            data-page-active="true"
            className="h-full"
          >
            {outlet}
          </div>
        )}
      </MusicLayout>

      <GlobalMusicPlayer />

      <CastVolumeHud />

      <ConfirmDialogHost />

      <Suspense fallback={null}>
        <FullScreenPlayer
          isFullScreen={isFullScreenPlayer}
          onClose={() => setStoreFullScreen(false)}
        />
      </Suspense>
    </RootPagerContext.Provider>
  );
}
