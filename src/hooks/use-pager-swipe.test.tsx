import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, useRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { usePagerSwipe } from "./use-pager-swipe";
import {
  RootPagerContext,
  type RootPagerContextValue,
  type RootTabId,
} from "./use-root-pager";

interface TouchPoint {
  clientX: number;
  clientY: number;
  identifier?: number;
}

const makeTouchEvent = (
  type: string,
  points: TouchPoint[],
  changed: TouchPoint[] = points
) => {
  const withIds = (list: TouchPoint[]) =>
    list.map((p, idx) => ({ identifier: p.identifier ?? idx, ...p }));
  const event = new Event(type, { bubbles: true, cancelable: true });
  Object.defineProperty(event, "touches", { value: withIds(points) });
  Object.defineProperty(event, "changedTouches", { value: withIds(changed) });
  return event;
};

const WIDTH = 400;

describe("usePagerSwipe 歌单页横向分页", () => {
  let container: HTMLDivElement | null = null;
  let root: Root | null = null;

  beforeEach(() => {
    (
      globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
    ).IS_REACT_ACT_ENVIRONMENT = true;
    vi.useFakeTimers();
  });

  afterEach(() => {
    act(() => root?.unmount());
    container?.remove();
    container = null;
    root = null;
    vi.useRealTimers();
  });

  const mount = (
    index: number,
    onChange = vi.fn(),
    onEdge = vi.fn(),
    onNeighborIntent = vi.fn()
  ) => {
    function Harness() {
      const stageRef = useRef<HTMLDivElement>(null);
      const viewportRef = useRef<HTMLDivElement>(null);
      const trackRef = useRef<HTMLDivElement>(null);
      usePagerSwipe(
        { stageRef, viewportRef, trackRef },
        {
          count: 4,
          index,
          onChange,
          onEdge,
          onNeighborIntent,
        }
      );
      return (
        <div ref={stageRef} data-testid="stage">
          <div ref={viewportRef} data-testid="viewport">
            <div ref={trackRef} data-testid="track">
              {[0, 1, 2, 3].map((i) => (
                <div key={i} data-testid={`page-${i}`} />
              ))}
            </div>
          </div>
        </div>
      );
    }

    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    act(() => root!.render(<Harness />));

    const viewport = container.querySelector(
      '[data-testid="viewport"]'
    ) as HTMLElement;
    const track = container.querySelector(
      '[data-testid="track"]'
    ) as HTMLElement;
    const stage = container.querySelector(
      '[data-testid="stage"]'
    ) as HTMLElement;
    // jsdom 不做布局，手动给一个视口宽度
    Object.defineProperty(viewport, "clientWidth", {
      configurable: true,
      value: WIDTH,
    });

    return { viewport, track, stage };
  };

  const gesture = (
    viewport: HTMLElement,
    from: [number, number],
    to: [number, number]
  ) => {
    act(() => {
      viewport.dispatchEvent(
        makeTouchEvent("touchstart", [{ clientX: from[0], clientY: from[1] }])
      );
      viewport.dispatchEvent(
        makeTouchEvent("touchmove", [{ clientX: to[0], clientY: to[1] }])
      );
      viewport.dispatchEvent(
        makeTouchEvent("touchend", [], [{ clientX: to[0], clientY: to[1] }])
      );
    });
  };

  it("左滑超过阈值切到下一页，轨道对齐 -400px", () => {
    const onChange = vi.fn();
    const { viewport, track } = mount(0, onChange);

    gesture(viewport, [300, 300], [220, 302]);

    expect(track.style.transform).toContain("-400px");
    act(() => vi.advanceTimersByTime(300));
    expect(onChange).toHaveBeenCalledWith(1);
  });

  it("右滑超过阈值回上一页", () => {
    const onChange = vi.fn();
    const { viewport } = mount(2, onChange);

    gesture(viewport, [100, 300], [200, 301]);

    act(() => vi.advanceTimersByTime(300));
    expect(onChange).toHaveBeenCalledWith(1);
  });

  it("位移不足阈值回弹，不切页", () => {
    const onChange = vi.fn();
    const { viewport, track } = mount(1, onChange);

    gesture(viewport, [300, 300], [270, 300]);

    expect(onChange).not.toHaveBeenCalled();
    expect(track.style.transform).toContain("-400px");
  });

  it("第一页右滑：整页滑出并跳转上一个根 tab", () => {
    const onChange = vi.fn();
    const onEdge = vi.fn();
    const { viewport, stage } = mount(0, onChange, onEdge);

    gesture(viewport, [100, 300], [200, 302]);

    expect(onChange).not.toHaveBeenCalled();
    expect(stage.style.transform).toContain("400px");

    act(() => vi.advanceTimersByTime(300));
    expect(onEdge).toHaveBeenCalledWith("prev");
  });

  it("最后一页左滑：整页滑出并跳转下一个根 tab", () => {
    const onEdge = vi.fn();
    const { viewport, stage } = mount(3, vi.fn(), onEdge);

    gesture(viewport, [300, 300], [180, 302]);

    expect(stage.style.transform).toContain("-400px");

    act(() => vi.advanceTimersByTime(300));
    expect(onEdge).toHaveBeenCalledWith("next");
  });

  it("纵向滑动不翻页，也不触发边缘跳转", () => {
    const onChange = vi.fn();
    const onEdge = vi.fn();
    const { viewport } = mount(0, onChange, onEdge);

    gesture(viewport, [300, 300], [296, 380]);
    act(() => vi.advanceTimersByTime(200));

    expect(onChange).not.toHaveBeenCalled();
    expect(onEdge).not.toHaveBeenCalled();
  });

  it("横向锁定后提前挂载相邻页", () => {
    const onNeighborIntent = vi.fn();
    const { viewport } = mount(1, vi.fn(), vi.fn(), onNeighborIntent);

    gesture(viewport, [300, 300], [250, 301]);

    expect(onNeighborIntent).toHaveBeenCalledWith(2);
  });

  describe("与 RootPagerContext 联动", () => {
    const createMockRootPager = (
      overrides?: Partial<RootPagerContextValue>
    ): RootPagerContextValue => ({
      activePath: "/mine",
      canSlideEdge: vi.fn(() => true),
      getViewportWidth: vi.fn(() => WIDTH),
      prepareEdgeNeighbor: vi.fn<RootPagerContextValue["prepareEdgeNeighbor"]>(
        () => "/settings"
      ),
      dragRootBy: vi.fn(),
      getRootDragOffset: vi.fn(() => 0),
      cancelRootDrag: vi.fn(),
      commitRootEdge: vi.fn(),
      registerAligner: vi.fn(() => () => {}),
      ...overrides,
    });

    const mountWithRoot = (
      opts: {
        count?: number;
        index: number;
        rootTab: RootTabId;
        isPageActive?: boolean;
      },
      rootPager: RootPagerContextValue
    ) => {
      const onChange = vi.fn();
      const onEdge = vi.fn();
      const count = opts.count ?? 4;

      function Harness({
        index,
        isPageActive = true,
      }: {
        index: number;
        isPageActive?: boolean;
      }) {
        const viewportRef = useRef<HTMLDivElement>(null);
        const trackRef = useRef<HTMLDivElement>(null);
        usePagerSwipe(
          { viewportRef, trackRef },
          {
            count,
            index,
            onChange,
            onEdge,
            rootTab: opts.rootTab,
            isPageActive,
          }
        );
        return (
          <div ref={viewportRef} data-testid="viewport">
            {count > 1 && (
              <div ref={trackRef} data-testid="track">
                {Array.from({ length: count }).map((_, i) => (
                  <div key={i} />
                ))}
              </div>
            )}
          </div>
        );
      }

      container = document.createElement("div");
      document.body.appendChild(container);
      root = createRoot(container);
      act(() =>
        root!.render(
          <RootPagerContext.Provider value={rootPager}>
            <Harness index={opts.index} isPageActive={opts.isPageActive} />
          </RootPagerContext.Provider>
        )
      );

      const viewport = container.querySelector(
        '[data-testid="viewport"]'
      ) as HTMLElement;
      Object.defineProperty(viewport, "clientWidth", {
        configurable: true,
        value: WIDTH,
      });

      const rerender = (index: number, isPageActive = true) => {
        act(() =>
          root!.render(
            <RootPagerContext.Provider value={rootPager}>
              <Harness index={index} isPageActive={isPageActive} />
            </RootPagerContext.Provider>
          )
        );
      };

      return {
        viewport,
        track: container.querySelector(
          '[data-testid="track"]'
        ) as HTMLElement | null,
        onChange,
        onEdge,
        rerender,
      };
    };

    it("最后一页左滑时联动根轨道并提交切换，不走 stageRef 兜底", () => {
      const rootPager = createMockRootPager();
      const { viewport, onEdge } = mountWithRoot(
        { index: 3, rootTab: "mine" },
        rootPager
      );

      gesture(viewport, [300, 200], [180, 202]);

      expect(rootPager.prepareEdgeNeighbor).toHaveBeenCalledWith(
        "mine",
        "next"
      );
      expect(rootPager.dragRootBy).toHaveBeenCalledWith(-110);
      expect(rootPager.commitRootEdge).toHaveBeenCalledWith("mine", "next");
      expect(onEdge).not.toHaveBeenCalled();
    });

    it("边缘拖拽未达阈值时调用 cancelRootDrag(true) 回弹", () => {
      const rootPager = createMockRootPager();
      const { viewport } = mountWithRoot(
        { count: 1, index: 0, rootTab: "favorites" },
        rootPager
      );

      act(() => {
        viewport.dispatchEvent(
          makeTouchEvent("touchstart", [{ clientX: 200, clientY: 200 }])
        );
        viewport.dispatchEvent(
          makeTouchEvent("touchmove", [{ clientX: 180, clientY: 200 }])
        );
        vi.advanceTimersByTime(400);
        viewport.dispatchEvent(
          makeTouchEvent("touchend", [], [{ clientX: 180, clientY: 200 }])
        );
      });

      expect(rootPager.dragRootBy).toHaveBeenCalledWith(-10);
      expect(rootPager.cancelRootDrag).toHaveBeenCalledWith(true);
      expect(rootPager.commitRootEdge).not.toHaveBeenCalled();
    });

    it("链尾（settings 左滑）不可滑方向不跟手也不提交", () => {
      const rootPager = createMockRootPager({
        canSlideEdge: vi.fn((_tab, dir) => dir === "prev"),
      });
      const { viewport } = mountWithRoot(
        { count: 1, index: 0, rootTab: "settings" },
        rootPager
      );

      gesture(viewport, [300, 200], [150, 200]);

      expect(rootPager.prepareEdgeNeighbor).not.toHaveBeenCalled();
      expect(rootPager.dragRootBy).not.toHaveBeenCalled();
      expect(rootPager.commitRootEdge).not.toHaveBeenCalled();
    });

    it("手势从边缘反向划回内部子 Tab 时复位根轨道并平移内部轨道", () => {
      const rootPager = createMockRootPager();
      const { viewport, track, onChange } = mountWithRoot(
        { count: 4, index: 3, rootTab: "mine" },
        rootPager
      );

      act(() => {
        viewport.dispatchEvent(
          makeTouchEvent("touchstart", [{ clientX: 200, clientY: 200 }])
        );
        // 先左滑进入边缘
        viewport.dispatchEvent(
          makeTouchEvent("touchmove", [{ clientX: 140, clientY: 200 }])
        );
        // 再反向右滑超过起点，切回第 2 页方向
        viewport.dispatchEvent(
          makeTouchEvent("touchmove", [{ clientX: 280, clientY: 200 }])
        );
        viewport.dispatchEvent(
          makeTouchEvent("touchend", [], [{ clientX: 280, clientY: 200 }])
        );
      });

      expect(rootPager.cancelRootDrag).toHaveBeenCalledWith(false);
      expect(track?.style.transform).toContain("-800px");
      act(() => vi.advanceTimersByTime(300));
      expect(onChange).toHaveBeenCalledWith(2);
    });

    it("连续快速甩动（280ms 动画未结束即再次触摸）时立即提交上次切页", () => {
      const rootPager = createMockRootPager();
      const { viewport, onChange } = mountWithRoot(
        { count: 4, index: 0, rootTab: "mine" },
        rootPager
      );

      gesture(viewport, [300, 200], [180, 200]);
      // 未等 280ms 动画结束直接再次发起第二次滑屏
      gesture(viewport, [300, 200], [180, 200]);

      expect(onChange).toHaveBeenNthCalledWith(1, 1);
      act(() => vi.advanceTimersByTime(300));
      expect(onChange).toHaveBeenNthCalledWith(2, 2);
    });

    it("后台非激活页（isPageActive=false）对齐时瞬时落位不播过渡动画", () => {
      const rootPager = createMockRootPager();
      const { track, rerender } = mountWithRoot(
        { count: 4, index: 0, rootTab: "mine", isPageActive: false },
        rootPager
      );

      rerender(3, false);
      expect(track?.style.transition).toBe("none");
      expect(track?.style.transform).toContain("-1200px");
    });

    it("翻页动画途中按压未过死区触发 options.index 提交时不应重开过渡抢轨道，滑回可正常回到原页", () => {
      const rootPager = createMockRootPager();
      const { viewport, track, onChange, rerender } = mountWithRoot(
        { count: 4, index: 0, rootTab: "mine" },
        rootPager
      );

      // 先从 0 滑到 1（进入 280ms 滑行动画，pendingChange=1 尚未到期）
      gesture(viewport, [300, 200], [180, 200]);

      // 立刻再次触摸准备滑回（按下触发 flushPendingChange -> onChange(1)）
      act(() => {
        viewport.dispatchEvent(
          makeTouchEvent("touchstart", [
            { identifier: 1, clientX: 80, clientY: 200 },
          ])
        );
      });
      expect(onChange).toHaveBeenCalledWith(1);
      expect(track?.style.transition).toBe("none");

      // 在手指还没动够 10px 锁轴前，外部 React 把 options.index 更新为 1
      rerender(1);
      // 手指依然按在屏幕上，useLayoutEffect 不得重新启动 280ms 过渡
      expect(track?.style.transition).toBe("none");

      // 紧接着向右滑回第 0 页
      act(() => {
        viewport.dispatchEvent(
          makeTouchEvent("touchmove", [
            { identifier: 1, clientX: 240, clientY: 200 },
          ])
        );
        viewport.dispatchEvent(
          makeTouchEvent(
            "touchend",
            [],
            [{ identifier: 1, clientX: 240, clientY: 200 }]
          )
        );
      });
      expect(track?.style.transform).toBe("translate3d(0px, 0, 0)");

      act(() => vi.advanceTimersByTime(300));
      expect(onChange).toHaveBeenLastCalledWith(0);
    });

    it("touchstart 冻结外层根轨道过渡后若转入页内子 Tab 滑动，应立即归位根轨道", () => {
      const rootPager = createMockRootPager({
        getRootDragOffset: vi.fn(() => 80),
      });
      const { viewport, onChange } = mountWithRoot(
        { count: 3, index: 0, rootTab: "mine" },
        rootPager
      );

      act(() => {
        viewport.dispatchEvent(
          makeTouchEvent("touchstart", [
            { identifier: 1, clientX: 300, clientY: 200 },
          ])
        );
        // 向左滑动进入子 Tab 1（!isEdge）
        viewport.dispatchEvent(
          makeTouchEvent("touchmove", [
            { identifier: 1, clientX: 160, clientY: 200 },
          ])
        );
      });

      expect(rootPager.cancelRootDrag).toHaveBeenCalledWith(true);
      act(() => {
        viewport.dispatchEvent(
          makeTouchEvent(
            "touchend",
            [],
            [{ identifier: 1, clientX: 160, clientY: 200 }]
          )
        );
      });
      act(() => vi.advanceTimersByTime(300));
      expect(onChange).toHaveBeenCalledWith(1);
    });

    it("悬浮播放条上下保护带内侧滑不触发页面切换，正文中可正常侧滑", () => {
      const onChange = vi.fn();
      const { viewport } = mount(0, onChange);

      const bar = document.createElement("div");
      bar.setAttribute("data-now-playing-bar", "");
      vi.spyOn(bar, "getBoundingClientRect").mockReturnValue({
        left: 12,
        right: 388,
        top: 680,
        bottom: 730,
        width: 376,
        height: 50,
        x: 12,
        y: 680,
        toJSON: () => ({}),
      });
      document.body.appendChild(bar);

      try {
        // 播放条上方紧邻区（680 - 15 = 665）侧滑：忽略
        gesture(viewport, [300, 665], [160, 665]);
        // 播放条下方紧邻区（730 + 15 = 745）侧滑：忽略
        gesture(viewport, [300, 745], [160, 745]);
        act(() => vi.advanceTimersByTime(300));
        expect(onChange).not.toHaveBeenCalled();

        // 正文区（clientY = 300）侧滑：正常切页
        gesture(viewport, [300, 300], [160, 300]);
        act(() => vi.advanceTimersByTime(300));
        expect(onChange).toHaveBeenCalledWith(1);
      } finally {
        bar.remove();
      }
    });

    it("enabled 从 false 变为 true 且视口延后挂载时，仍可正常绑定横向滑动切换", () => {
      const onChange = vi.fn();
      function DelayedHarness({ open }: { open: boolean }) {
        const viewportRef = useRef<HTMLDivElement>(null);
        const trackRef = useRef<HTMLDivElement>(null);
        usePagerSwipe(
          { viewportRef, trackRef },
          { count: 2, index: 0, onChange, enabled: open }
        );
        if (!open) return null;
        return (
          <div data-slot="drawer-content">
            <div ref={viewportRef} data-testid="delayed-viewport">
              <div ref={trackRef} data-testid="delayed-track">
                <div>热门评论</div>
                <div>最新评论</div>
              </div>
            </div>
          </div>
        );
      }

      container = document.createElement("div");
      document.body.appendChild(container);
      root = createRoot(container);

      act(() => root!.render(<DelayedHarness open={false} />));
      act(() => root!.render(<DelayedHarness open={true} />));

      const viewport = container.querySelector(
        '[data-testid="delayed-viewport"]'
      ) as HTMLElement;
      Object.defineProperty(viewport, "clientWidth", {
        configurable: true,
        value: WIDTH,
      });

      const bar = document.createElement("div");
      bar.setAttribute("data-now-playing-bar", "");
      vi.spyOn(bar, "getBoundingClientRect").mockReturnValue({
        left: 12,
        right: 388,
        top: 680,
        bottom: 730,
        width: 376,
        height: 50,
        x: 12,
        y: 680,
        toJSON: () => ({}),
      });
      document.body.appendChild(bar);

      try {
        // 抽屉内的横向滑动即使落在播放条 Y 区间内也应正常切换
        gesture(viewport, [300, 700], [150, 700]);
        act(() => vi.advanceTimersByTime(300));
        expect(onChange).toHaveBeenCalledWith(1);
      } finally {
        bar.remove();
      }
    });
  });

  describe("多指触控防护（防卡在两页中间）", () => {
    it("横向滑动中途第二根手指轻点再抬起，主手指继续滑动并松手应正常切到下一页", () => {
      const onChange = vi.fn();
      const { viewport, track } = mount(0, onChange);
      const p1Start = { identifier: 1, clientX: 320, clientY: 200 };
      const p1Mid = { identifier: 1, clientX: 280, clientY: 200 };
      const p2Tap = { identifier: 2, clientX: 100, clientY: 400 };
      const p1End = { identifier: 1, clientX: 160, clientY: 200 };

      act(() => {
        viewport.dispatchEvent(makeTouchEvent("touchstart", [p1Start]));
        viewport.dispatchEvent(makeTouchEvent("touchmove", [p1Mid]));
        // 另一根手指轻点一下再松开
        viewport.dispatchEvent(
          makeTouchEvent("touchstart", [p1Mid, p2Tap], [p2Tap])
        );
        viewport.dispatchEvent(makeTouchEvent("touchend", [p1Mid], [p2Tap]));
        // 次指抬起后主手指继续拉过阈值并松开
        viewport.dispatchEvent(makeTouchEvent("touchmove", [p1End]));
        viewport.dispatchEvent(makeTouchEvent("touchend", [], [p1End]));
      });

      expect(track.style.transform).toBe("translate3d(-400px, 0, 0)");
      act(() => vi.advanceTimersByTime(300));
      expect(onChange).toHaveBeenCalledWith(1);
    });

    it("第二根手指按住未松、主手指先抬起时也应立即结算切页而不是卡在中间", () => {
      const onChange = vi.fn();
      const { viewport, track } = mount(0, onChange);
      const p1Start = { identifier: 1, clientX: 320, clientY: 200 };
      const p1Move = { identifier: 1, clientX: 180, clientY: 200 };
      const p2Hold = { identifier: 2, clientX: 80, clientY: 380 };

      act(() => {
        viewport.dispatchEvent(makeTouchEvent("touchstart", [p1Start]));
        viewport.dispatchEvent(makeTouchEvent("touchmove", [p1Move]));
        viewport.dispatchEvent(
          makeTouchEvent("touchstart", [p1Move, p2Hold], [p2Hold])
        );
        // 主手指先离开屏幕，此时 touches 里仍剩第二根手指
        viewport.dispatchEvent(makeTouchEvent("touchend", [p2Hold], [p1Move]));
      });

      expect(track.style.transform).toBe("translate3d(-400px, 0, 0)");
      act(() => vi.advanceTimersByTime(300));
      expect(onChange).toHaveBeenCalledWith(1);
    });
  });

  describe("起手平滑与在途动画冻结", () => {
    it("越过 10px 锁轴阈值第一帧应扣除死区从平滑偏移起滑，不直接跳出全量距离", () => {
      const { viewport, track } = mount(0);
      act(() => {
        viewport.dispatchEvent(
          makeTouchEvent("touchstart", [
            { identifier: 1, clientX: 300, clientY: 200 },
          ])
        );
        // 第一个越过 10px 锁轴阈值的 touchmove（-12px）应平滑扣除 10px 死区，只偏移 -2px
        viewport.dispatchEvent(
          makeTouchEvent("touchmove", [
            { identifier: 1, clientX: 288, clientY: 200 },
          ])
        );
      });
      expect(track.style.transform).toBe("translate3d(-2px, 0, 0)");
    });

    it("翻页滑行动画途中再次触摸接手时应在 touchstart 即刻冻结 transition，避免先跑再回跳", () => {
      const { viewport, track } = mount(0);
      gesture(viewport, [300, 200], [180, 200]);
      // 此时处于 280ms 翻页滑行过渡期
      expect(track.style.transition).not.toBe("none");

      act(() => {
        viewport.dispatchEvent(
          makeTouchEvent("touchstart", [
            { identifier: 1, clientX: 280, clientY: 200 },
          ])
        );
      });
      // 按下瞬间即冻结过渡动画，不拖到 10px 锁轴后才停
      expect(track.style.transition).toBe("none");
    });

    it("边缘轻触一指未滑时另一指按上并接管滑动，或第一指先松手，留存手指不断触可正常翻页", () => {
      const onChange = vi.fn();
      const { viewport, track } = mount(0, onChange);
      const palm = { identifier: 1, clientX: 20, clientY: 500 };
      const swipeStart = { identifier: 2, clientX: 320, clientY: 200 };
      const swipeEnd = { identifier: 2, clientX: 160, clientY: 200 };

      act(() => {
        // 掌心/一指先轻搭屏幕，第二指直接按上准备滑，随后掌心抬起，第二指继续横滑
        viewport.dispatchEvent(makeTouchEvent("touchstart", [palm]));
        viewport.dispatchEvent(
          makeTouchEvent("touchstart", [palm, swipeStart], [swipeStart])
        );
        viewport.dispatchEvent(
          makeTouchEvent("touchmove", [palm, swipeEnd], [swipeEnd])
        );
        viewport.dispatchEvent(makeTouchEvent("touchend", [palm], [swipeEnd]));
      });

      expect(track.style.transform).toBe("translate3d(-400px, 0, 0)");
      act(() => vi.advanceTimersByTime(300));
      expect(onChange).toHaveBeenCalledWith(1);
    });

    it("动画途中只轻点不滑动即松手时，应恢复过渡动画归位而不卡在半路", () => {
      const { viewport, track } = mount(0);
      gesture(viewport, [300, 200], [180, 200]);

      act(() => {
        viewport.dispatchEvent(
          makeTouchEvent("touchstart", [
            { identifier: 1, clientX: 280, clientY: 200 },
          ])
        );
        expect(track.style.transition).toBe("none");
        viewport.dispatchEvent(
          makeTouchEvent(
            "touchend",
            [],
            [{ identifier: 1, clientX: 280, clientY: 200 }]
          )
        );
      });

      expect(track.style.transition).not.toBe("none");
    });
  });
});
