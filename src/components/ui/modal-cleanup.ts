import * as React from "react";

const OPEN_MODAL_SELECTOR =
  '[data-slot="drawer-content"][data-state="open"], [data-slot="dialog-content"][data-state="open"]';

/**
 * 当页面上已无打开的 Drawer / Dialog 时，清除 Radix DismissableLayer
 * 遗留在 body 上的 `pointer-events: none`，避免跨页切换或快速销毁时整页点不动。
 */
export function releaseBodyPointerEventsIfIdle() {
  if (typeof document === "undefined") return;
  if (document.body.style.pointerEvents !== "none") return;
  const hasOpenModal = document.querySelector(OPEN_MODAL_SELECTOR);
  if (!hasOpenModal) {
    document.body.style.pointerEvents = "";
  }
}

/**
 * 监听模态层从打开切为关闭，或在打开状态下直接卸载时，及时释放 body 指针拦截。
 */
export function useModalPointerEventsCleanup(open?: boolean) {
  const wasOpenRef = React.useRef(Boolean(open));

  React.useEffect(() => {
    const isOpenNow = Boolean(open);
    const wasOpen = wasOpenRef.current;
    wasOpenRef.current = isOpenNow;
    if (isOpenNow || !wasOpen) return;
    releaseBodyPointerEventsIfIdle();
    const raf = requestAnimationFrame(releaseBodyPointerEventsIfIdle);
    const timer = window.setTimeout(releaseBodyPointerEventsIfIdle, 550);
    return () => {
      cancelAnimationFrame(raf);
      window.clearTimeout(timer);
    };
  }, [open]);

  React.useEffect(() => {
    return () => {
      if (!wasOpenRef.current) return;
      releaseBodyPointerEventsIfIdle();
      requestAnimationFrame(releaseBodyPointerEventsIfIdle);
    };
  }, []);
}
