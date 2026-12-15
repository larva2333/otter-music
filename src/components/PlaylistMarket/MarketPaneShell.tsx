import {
  createRef,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type Ref,
  type RefObject,
} from "react";
import { cn } from "@/lib/utils";

/** 发现页各分类 Section 共用的滚动接驳参数 */
export interface MarketSectionProps {
  barId?: string;
  isActive?: boolean;
  /** 外层共享的滚动容器 ref（单容器页面复用） */
  scrollRef?: RefObject<HTMLElement | null>;
  /** 将当前可见的滚动容器节点同步回 MarketCategoryPane */
  onScrollNode?: (node: HTMLDivElement | null) => void;
}

/**
 * 发现页二级标题栏容器：固定 52px 高度、底部分割线与柔和阴影，
 * 不随下方列表滚动，并标记 data-tap-top 支持点击空白区域回到顶部。
 */
export function MarketSubHeader({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}) {
  return (
    <div
      data-tap-top=""
      className={cn(
        "relative z-10 shrink-0 flex items-center px-5 h-[52px] pt-1 bg-background/95 border-b border-border/30 shadow-sm",
        className
      )}
    >
      {children}
    </div>
  );
}

interface MarketPaneShellProps {
  header?: ReactNode;
  barId?: string;
  isActive?: boolean;
  scrollRef?: Ref<HTMLDivElement>;
  scrollClassName?: string;
  children: ReactNode;
}

/**
 * 发现页单滚动区分类面板布局壳：
 * 上方放置固定的二级标题（shrink-0），下方为独立纵向滚动容器，
 * 统一挂载 data-market-pane / data-page-scroll / data-page-active。
 */
export function MarketPaneShell({
  header,
  barId,
  isActive = true,
  scrollRef,
  scrollClassName,
  children,
}: MarketPaneShellProps) {
  return (
    <div className="flex flex-1 min-h-0 flex-col overflow-hidden">
      {header}
      <div
        ref={scrollRef}
        data-market-pane={barId}
        data-page-scroll={isActive ? "" : undefined}
        data-page-active={isActive ? "true" : "false"}
        aria-hidden={!isActive || undefined}
        className={cn(
          "flex-1 min-h-0 overflow-y-auto custom-scrollbar",
          scrollClassName
        )}
      >
        {children}
      </div>
    </div>
  );
}

export interface SubTabPaneItem<T extends string> {
  id: T;
  render: (ctx: {
    isTabActive: boolean;
    scrollRef: RefObject<HTMLDivElement | null>;
  }) => ReactNode;
}

interface MarketSubTabPanesProps<T extends string> {
  header: ReactNode;
  barId?: string;
  isPageActive?: boolean;
  activeTab: T;
  /** 可选 sessionStorage 前缀；设置后跨一级分类重建也能恢复各子 tab 滚动位置 */
  storagePrefix?: string;
  onScrollNode?: (node: HTMLDivElement | null) => void;
  panes: readonly SubTabPaneItem<T>[];
}

function readSavedScrollTop(storagePrefix: string | undefined, tabId: string) {
  if (!storagePrefix || typeof sessionStorage === "undefined") return 0;
  try {
    const raw = sessionStorage.getItem(`${storagePrefix}:${tabId}`);
    const parsed = raw ? Number(raw) : 0;
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
  } catch {
    return 0;
  }
}

/**
 * 发现页多二级 Tab 布局壳：
 * - 上方放置固定的二级标题；
 * - 下方为每个已访问的二级 Tab 各自保留独立的纵向滚动容器（非激活项用 hidden 保活）；
 * - 切走时通过被动 scroll 监听保存各自 scrollTop，切回时同步恢复原位置不回顶。
 */
export function MarketSubTabPanes<T extends string>({
  header,
  barId,
  isPageActive = true,
  activeTab,
  storagePrefix,
  onScrollNode,
  panes,
}: MarketSubTabPanesProps<T>) {
  const [visitedTabs, setVisitedTabs] = useState<Set<T>>(
    () => new Set([activeTab])
  );
  if (!visitedTabs.has(activeTab)) {
    setVisitedTabs((prev) => new Set(prev).add(activeTab));
  }

  const paneIdsKey = panes.map((p) => p.id).join("\0");
  const paneRefs = useMemo(() => {
    const map = new Map<T, RefObject<HTMLDivElement | null>>();
    for (const pane of panes) {
      map.set(pane.id, createRef<HTMLDivElement>());
    }
    return map;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [paneIdsKey]);

  const savedScrollTopsRef = useRef<Map<T, number>>(new Map());

  // 实时记录当前可见子 tab 的滚动位置；加上 hidden 后忽略浏览器可能触发的 0 偏移事件
  useEffect(() => {
    const el = paneRefs.get(activeTab)?.current;
    if (!el) return;

    const handleScroll = () => {
      if (el.classList.contains("hidden")) return;
      const top = el.scrollTop;
      savedScrollTopsRef.current.set(activeTab, top);
      if (storagePrefix && typeof sessionStorage !== "undefined") {
        try {
          sessionStorage.setItem(`${storagePrefix}:${activeTab}`, String(top));
        } catch {
          // 忽略隐私模式下 storage 异常
        }
      }
    };

    el.addEventListener("scroll", handleScroll, { passive: true });
    return () => el.removeEventListener("scroll", handleScroll);
  }, [activeTab, storagePrefix, paneRefs]);

  // 切换到某一二级 Tab 时：同步把当前滚动容器上报给外层，并恢复它上次保存的 scrollTop
  useLayoutEffect(() => {
    const el = paneRefs.get(activeTab)?.current;
    onScrollNode?.(el ?? null);
    if (!el) return;

    let targetTop = savedScrollTopsRef.current.get(activeTab);
    if (targetTop === undefined) {
      targetTop = readSavedScrollTop(storagePrefix, activeTab);
      savedScrollTopsRef.current.set(activeTab, targetTop);
    }

    if (el.scrollTop !== targetTop) {
      el.scrollTop = targetTop;
    }

    // 若从外部恢复且列表异步撑开高度，内容撑开后再补还原一次，用户主动滚动后取消
    if (targetTop > 0 && el.scrollTop < targetTop - 1) {
      let cancelled = false;
      const cancelOnScroll = () => {
        cancelled = true;
      };
      el.addEventListener("scroll", cancelOnScroll, {
        once: true,
        passive: true,
      });

      const restoreWhenReady = () => {
        if (cancelled) return;
        if (el.scrollHeight >= targetTop + el.clientHeight) {
          el.scrollTop = targetTop;
          cancelled = true;
          el.removeEventListener("scroll", cancelOnScroll);
        }
      };

      const ro =
        typeof ResizeObserver !== "undefined"
          ? new ResizeObserver(restoreWhenReady)
          : null;
      if (ro) {
        ro.observe(el);
        Array.from(el.children).forEach((child) => ro.observe(child));
      }
      const raf = requestAnimationFrame(restoreWhenReady);

      return () => {
        cancelled = true;
        cancelAnimationFrame(raf);
        ro?.disconnect();
        el.removeEventListener("scroll", cancelOnScroll);
      };
    }
  }, [activeTab, isPageActive, storagePrefix, paneRefs, onScrollNode]);

  return (
    <div className="flex flex-1 min-h-0 flex-col overflow-hidden">
      {header}
      <div className="relative flex flex-1 min-h-0 flex-col overflow-hidden">
        {panes.map((pane) => {
          const isTabActive = pane.id === activeTab;
          const mounted = visitedTabs.has(pane.id);
          const scrollRef = paneRefs.get(pane.id)!;
          return (
            <div
              key={pane.id}
              ref={scrollRef}
              data-market-pane={isTabActive ? barId : undefined}
              data-market-subpane={pane.id}
              data-page-scroll={isPageActive && isTabActive ? "" : undefined}
              data-page-active={isPageActive && isTabActive ? "true" : "false"}
              aria-hidden={!isPageActive || !isTabActive || undefined}
              className={cn(
                "flex-1 min-h-0 overflow-y-auto custom-scrollbar",
                !isTabActive && "hidden"
              )}
            >
              {mounted
                ? pane.render({
                    isTabActive: isPageActive && isTabActive,
                    scrollRef,
                  })
                : null}
            </div>
          );
        })}
      </div>
    </div>
  );
}
