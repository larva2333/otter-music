import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type RefObject,
} from "react";

export interface TabIndicatorRect {
  left: number;
  top: number;
  width: number;
}

const INDICATOR_SETTLE_MS = 280;
const INDICATOR_EASING = "cubic-bezier(0.32, 0.72, 0, 1)";
const INDICATOR_TRANSITION = `transform ${INDICATOR_SETTLE_MS}ms ${INDICATOR_EASING}, width ${INDICATOR_SETTLE_MS}ms ${INDICATOR_EASING}`;
const MIRROR_TRANSITION = `transform ${INDICATOR_SETTLE_MS}ms ${INDICATOR_EASING}`;

/**
 * 将顶部 Tab 滑块与页面横向分页轨道绑定：
 * - 提前缓存全部按钮的布局尺寸，拖动和动画期间 0 次重排读取；
 * - 滑块使用「overflow-hidden 视口 + 内部反向平移镜像文字层」的双层反色裁剪方案：
 *   滑块永远位于底层按钮灰底之上（绝不发灰），且被滑块覆盖到的文字实时精准反色，
 *   滑离时立即露回清晰的常规字色；
 * - 拖动中随轨道进度 1:1 插值跟手平移，松手与页面同曲线 280ms 同步落位。
 */
export function useTabIndicatorSync(options: {
  barRef: RefObject<HTMLElement | null>;
  activeIndex: number;
  ids: readonly string[];
  /** 如何从容器内查找第 i 个按钮 */
  attrName: string;
  /** 切换后是否自动将该按钮居中滚入横向滚动栏 */
  autoScrollBar?: boolean;
  /** 外部容器延迟挂载/显隐变化（如抽屉 open）时重测，默认不需要 */
  measureKey?: string | number | boolean;
}) {
  const {
    barRef,
    activeIndex,
    ids,
    attrName,
    autoScrollBar = false,
    measureKey,
  } = options;
  const indicatorRef = useRef<HTMLDivElement>(null);
  const mirrorRef = useRef<HTMLDivElement>(null);
  const metricsRef = useRef<(TabIndicatorRect | null)[]>([]);
  const settlingUntilRef = useRef(0);
  const hasMeasuredRef = useRef(false);
  const [readyRect, setReadyRect] = useState<TabIndicatorRect | null>(null);
  const [barWidth, setBarWidth] = useState<number>(0);

  /** 只记当前选中项的位置：消费者在任意重渲染时用 inline style 回写也不会写回旧位置 */
  const setActiveRect = useCallback((rect: TabIndicatorRect) => {
    setReadyRect((prev) =>
      prev &&
      prev.left === rect.left &&
      prev.top === rect.top &&
      prev.width === rect.width
        ? prev
        : rect
    );
  }, []);

  const idsKey = ids.join("\0");
  const idsRef = useRef(ids);
  const activeIndexRef = useRef(activeIndex);
  const lastBarWidthRef = useRef(0);
  useEffect(() => {
    idsRef.current = ids;
    activeIndexRef.current = activeIndex;
  }, [ids, activeIndex]);

  const scrollButtonIntoView = useCallback(
    (rect: TabIndicatorRect, smooth: boolean) => {
      if (!autoScrollBar) return;
      const bar = barRef.current;
      if (!bar) return;
      const targetLeft = Math.max(
        0,
        rect.left - (bar.clientWidth - rect.width) / 2
      );
      if (smooth && typeof bar.scrollTo === "function") {
        bar.scrollTo({ left: targetLeft, behavior: "smooth" });
      } else {
        bar.scrollLeft = targetLeft;
      }
    },
    [autoScrollBar, barRef]
  );

  const applyRect = useCallback((rect: TabIndicatorRect, animate: boolean) => {
    const node = indicatorRef.current;
    if (node) {
      node.style.transition = animate ? INDICATOR_TRANSITION : "none";
      node.style.transform = `translate3d(${rect.left}px, ${rect.top}px, 0)`;
      node.style.width = `${rect.width}px`;
    }
    const mirror = mirrorRef.current;
    if (mirror) {
      mirror.style.transition = animate ? MIRROR_TRANSITION : "none";
      mirror.style.transform = `translate3d(${-rect.left}px, ${-rect.top}px, 0)`;
    }
  }, []);

  const measureAll = useCallback(() => {
    const bar = barRef.current;
    if (!bar || bar.clientWidth <= 0) return;
    const rects = idsRef.current.map((id) => {
      const btn = bar.querySelector<HTMLElement>(`[${attrName}="${id}"]`);
      if (!btn || btn.offsetWidth === 0) return null;
      return {
        left: btn.offsetLeft,
        top: btn.offsetTop,
        width: btn.offsetWidth,
      };
    });
    metricsRef.current = rects;
    if (bar.scrollWidth > 0) {
      lastBarWidthRef.current = bar.clientWidth;
      setBarWidth((prev) =>
        prev === bar.scrollWidth ? prev : bar.scrollWidth
      );
    }
    const currentRect = rects[activeIndexRef.current] ?? null;
    if (!currentRect) return;
    const shouldAnimate = hasMeasuredRef.current;
    hasMeasuredRef.current = true;
    setActiveRect(currentRect);
    if (Date.now() >= settlingUntilRef.current) {
      applyRect(currentRect, shouldAnimate);
      scrollButtonIntoView(currentRect, false);
    }
  }, [attrName, barRef, applyRect, scrollButtonIntoView, setActiveRect]);

  // 仅在 ids 内容真正变化或 bar 尺寸真实变化时重测；
  // 不把 activeIndex 和引用不稳定的 ids 数组放进依赖，避免任意切换根 Tab 时
  // 触发全页面 1500+ 节点在动画帧内强制重排。
  useEffect(() => {
    const raf = requestAnimationFrame(measureAll);
    window.addEventListener("resize", measureAll);
    const bar = barRef.current;
    const ro =
      bar && typeof ResizeObserver !== "undefined"
        ? new ResizeObserver((entries) => {
            const width =
              entries[0]?.contentRect?.width ?? bar.clientWidth ?? 0;
            if (width <= 0 || Math.abs(width - lastBarWidthRef.current) < 1) {
              return;
            }
            measureAll();
          })
        : null;
    if (bar) ro?.observe(bar);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener("resize", measureAll);
      ro?.disconnect();
    };
  }, [measureAll, barRef, idsKey, measureKey]);

  // 仅 activeIndex 变化时优先走缓存 rects 移动滑块，免去全量 DOM 测量；缓存未就绪再补测一次
  useEffect(() => {
    const currentRect = metricsRef.current[activeIndex] ?? null;
    if (currentRect) {
      const shouldAnimate = hasMeasuredRef.current;
      hasMeasuredRef.current = true;
      if (Date.now() >= settlingUntilRef.current) {
        applyRect(currentRect, shouldAnimate);
        scrollButtonIntoView(currentRect, false);
        // 下一帧再同步 state（与 DOM 直写错开），避免在 effect 内同步 setState
        const raf = requestAnimationFrame(() => setActiveRect(currentRect));
        return () => cancelAnimationFrame(raf);
      }
      return;
    }
    const raf = requestAnimationFrame(measureAll);
    return () => cancelAnimationFrame(raf);
  }, [activeIndex, applyRect, scrollButtonIntoView, measureAll, setActiveRect]);

  // 拖动过程中实时插值平移指示器与反向镜像文字层（直接写 DOM，0 React re-render）
  const handleTrackDrag = useCallback((index: number, ratio: number) => {
    const node = indicatorRef.current;
    const mirror = mirrorRef.current;
    const rects = metricsRef.current;
    const from = rects[index];
    if (!node || !from) return;

    const dir = ratio >= 0 ? 1 : -1;
    const to = rects[index + dir];
    const t = to ? Math.min(1, Math.abs(ratio)) : 0;
    const left = to ? from.left + (to.left - from.left) * t : from.left;
    const width = to ? from.width + (to.width - from.width) * t : from.width;

    settlingUntilRef.current = 0;
    node.style.transition = "none";
    node.style.transform = `translate3d(${left}px, ${from.top}px, 0)`;
    if (Math.abs(width - from.width) > 0.5) {
      node.style.width = `${width}px`;
    }
    if (mirror) {
      mirror.style.transition = "none";
      mirror.style.transform = `translate3d(${-left}px, ${-from.top}px, 0)`;
    }
  }, []);

  // 松手瞬间与页面轨道同步以相同 280ms 缓动滑入目标位
  const handleTrackSettle = useCallback(
    (targetIndex: number, animate: boolean) => {
      const targetRect = metricsRef.current[targetIndex];
      if (!targetRect) return;
      settlingUntilRef.current = animate ? Date.now() + INDICATOR_SETTLE_MS : 0;
      setActiveRect(targetRect);
      applyRect(targetRect, animate);
      if (animate) scrollButtonIntoView(targetRect, true);
    },
    [applyRect, scrollButtonIntoView, setActiveRect]
  );

  return {
    indicatorRef,
    mirrorRef,
    barWidth,
    hasIndicator: readyRect !== null,
    initialRect: readyRect,
    handleTrackDrag,
    handleTrackSettle,
  };
}
