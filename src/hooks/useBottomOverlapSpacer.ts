import { useLayoutEffect, useState, type RefObject } from "react";
import { useMusicStore } from "@/store/music-store";

interface UseBottomOverlapSpacerOptions {
  scrollRef: RefObject<HTMLElement | null>;
  contentRef: RefObject<HTMLElement | null>;
  itemCount: number;
  /** 是否启用（传 false 时不计算、始终返回 0） */
  enabled?: boolean;
  /** 页面/Tab 是否处于激活状态，激活态变化时会重新测量 */
  active?: boolean;
  /**
   * 虚拟列表可传入最后一行索引元素选择器（如 `[data-index="${count - 1}"]`），
   * 直接以最后一行的真实底部位置判断是否落在底部播放条下方。
   */
  lastItemSelector?: string;
}

/** 列表末项与底部播放条/视口底边之间保留的舒适间距（px），避免紧贴播放条 */
const BOTTOM_CLEARANCE = 16;

/**
 * 动态计算列表底部所需的最小留白高度：
 * - 列表末项未进入底部播放条（含预留间距）下方时返回 0，避免短列表下方留白且可滑动；
 * - 一旦末项进入播放条下方被遮挡，则补足使其恰好能滑出到播放条上方并保留间距的留白高度。
 */
export function useBottomOverlapSpacer({
  scrollRef,
  contentRef,
  itemCount,
  enabled = true,
  active = true,
  lastItemSelector,
}: UseBottomOverlapSpacerOptions): number {
  const [spacerHeight, setSpacerHeight] = useState(0);
  const currentTrackId = useMusicStore(
    (s) => s.queue[s.currentIndex]?.id ?? null
  );

  useLayoutEffect(() => {
    if (!enabled) return;

    const scrollEl = scrollRef.current;
    const contentEl = contentRef.current;
    if (!scrollEl || !contentEl) return;

    const measure = () => {
      const scrollRect = scrollEl.getBoundingClientRect();
      const viewportHeight = scrollEl.clientHeight;
      if (viewportHeight <= 0 || scrollRect.height <= 0) return;

      if (itemCount === 0) {
        setSpacerHeight((prev) => (prev === 0 ? prev : 0));
        return;
      }

      let safeBottom = scrollRect.bottom;
      let hasBottomBar = false;
      const nowPlayingBar = document.querySelector<HTMLElement>(
        "[data-now-playing-bar]"
      );
      if (nowPlayingBar) {
        const style = window.getComputedStyle(nowPlayingBar);
        const rect = nowPlayingBar.getBoundingClientRect();
        if (
          style.visibility !== "hidden" &&
          rect.height > 0 &&
          rect.top < safeBottom &&
          rect.top > scrollRect.top
        ) {
          safeBottom = Math.min(safeBottom, rect.top);
          hasBottomBar = true;
        }
      }

      // 预留少量呼吸间距，让滑到底时最后一行不紧贴播放条
      const effectiveSafeBottom =
        safeBottom - (hasBottomBar ? BOTTOM_CLEARANCE : 0);
      const targetClearance = Math.max(
        0,
        Math.ceil(scrollRect.bottom - effectiveSafeBottom)
      );

      const contentHeight = contentEl.getBoundingClientRect().height;
      const lastRow = lastItemSelector
        ? contentEl.querySelector<HTMLElement>(lastItemSelector)
        : null;

      let nextHeight = 0;
      if (lastRow) {
        const naturalLastBottom =
          lastRow.getBoundingClientRect().bottom + scrollEl.scrollTop;
        const overlap = naturalLastBottom - effectiveSafeBottom;
        if (overlap > 0) {
          nextHeight = Math.max(
            targetClearance,
            Math.ceil(viewportHeight + overlap - contentHeight)
          );
        }
      } else if (lastItemSelector) {
        // 虚拟列表末尾行已被裁剪，说明列表已远超一屏
        if (scrollRect.top + contentHeight > effectiveSafeBottom) {
          nextHeight = targetClearance;
        }
      } else {
        const naturalBottom = scrollRect.top + contentHeight;
        if (naturalBottom > effectiveSafeBottom) {
          nextHeight = targetClearance;
        }
      }

      setSpacerHeight((prev) => (prev === nextHeight ? prev : nextHeight));
    };

    measure();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(measure);
    ro.observe(scrollEl);
    ro.observe(contentEl);
    const nowPlayingBar = document.querySelector<HTMLElement>(
      "[data-now-playing-bar]"
    );
    if (nowPlayingBar) ro.observe(nowPlayingBar);
    return () => ro.disconnect();
  }, [
    enabled,
    scrollRef,
    contentRef,
    itemCount,
    active,
    lastItemSelector,
    currentTrackId,
  ]);

  return enabled ? spacerHeight : 0;
}
