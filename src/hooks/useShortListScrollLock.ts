import { useLayoutEffect, type RefObject } from "react";
import { useMusicStore } from "@/store/music-store";

interface UseShortListScrollLockOptions {
  scrollRef: RefObject<HTMLElement | null>;
  contentRef: RefObject<HTMLElement | null>;
  /** 是否启用（外部接管滚动时传 false） */
  enabled?: boolean;
  /** 列表条数变化时重新判定是否需要锁定滚动 */
  itemCount: number;
  /** 页面/Tab 是否处于激活态，切回时重算 */
  active?: boolean;
}

/** 列表末项与底部播放条之间保留的舒适间距（px） */
const BOTTOM_CLEARANCE = 16;

/**
 * 列表末尾固定加一节透明留白（`.h-bottom-stack`）给播放条让位；
 * 当真实内容很短（例如只有 2~3 首歌，底部未触及播放条）时，锁住滚动不让划动，
 * 避免短列表下方划出空区域；一旦内容触及播放条或超出一屏，立即放开滚动。
 */
export function useShortListScrollLock({
  scrollRef,
  contentRef,
  enabled = true,
  itemCount,
  active = true,
}: UseShortListScrollLockOptions) {
  const currentTrackId = useMusicStore(
    (s) => s.queue[s.currentIndex]?.id ?? null
  );
  const isFullScreenPlayer = useMusicStore((s) => s.isFullScreenPlayer);

  useLayoutEffect(() => {
    const scrollEl = scrollRef.current;
    const contentEl = contentRef.current;
    if (!enabled || !active || !scrollEl || !contentEl) return;

    const apply = () => {
      if (scrollEl.clientHeight <= 0) return;
      const scrollRect = scrollEl.getBoundingClientRect();
      if (scrollRect.height <= 0) return;

      if (itemCount === 0) {
        scrollEl.style.overflowY = "hidden";
        if (scrollEl.scrollTop !== 0) scrollEl.scrollTop = 0;
        return;
      }

      let safeBottom = scrollRect.bottom;
      const nowPlayingBar = document.querySelector<HTMLElement>(
        "[data-now-playing-bar]"
      );
      if (nowPlayingBar) {
        const rect = nowPlayingBar.getBoundingClientRect();
        if (
          rect.height > 0 &&
          rect.top < safeBottom &&
          rect.top > scrollRect.top &&
          window.getComputedStyle(nowPlayingBar).visibility !== "hidden"
        ) {
          safeBottom = Math.min(safeBottom, rect.top - BOTTOM_CLEARANCE);
        }
      }

      const contentHeight = contentEl.getBoundingClientRect().height;
      const fits = scrollRect.top + contentHeight <= safeBottom + 1;
      scrollEl.style.overflowY = fits ? "hidden" : "";
      if (fits && scrollEl.scrollTop !== 0) {
        scrollEl.scrollTop = 0;
      }
    };

    apply();
    const ro =
      typeof ResizeObserver !== "undefined" ? new ResizeObserver(apply) : null;
    if (ro) {
      ro.observe(scrollEl);
      ro.observe(contentEl);
    }
    window.addEventListener("resize", apply);

    return () => {
      ro?.disconnect();
      window.removeEventListener("resize", apply);
      scrollEl.style.overflowY = "";
    };
  }, [
    enabled,
    scrollRef,
    contentRef,
    itemCount,
    active,
    currentTrackId,
    isFullScreenPlayer,
  ]);
}
