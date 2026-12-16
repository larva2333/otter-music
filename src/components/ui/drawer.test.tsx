import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { Drawer, DrawerContent, DrawerTitle } from "./drawer";
import { useExitLayerStore } from "@/hooks/useExitLayer";
import { isInsideOverlayLayer } from "@/hooks/gesture-axis";

describe("Drawer", () => {
  let root: Root | undefined;
  let container: HTMLDivElement | undefined;

  beforeEach(() => {
    (
      globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
    ).IS_REACT_ACT_ENVIRONMENT = true;
    useExitLayerStore.setState({ stack: [] });
    document.body.style.pointerEvents = "";
  });

  afterEach(() => {
    if (root) {
      act(() => root?.unmount());
    }
    container?.remove();
    document.body.style.pointerEvents = "";
    root = undefined;
    container = undefined;
  });

  it("通过退出栈返回关闭后立即解除 body 与遮罩层的 pointer-events 拦截", async () => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);

    let isOpen = true;
    const renderDrawer = (open: boolean) => {
      root!.render(
        <Drawer
          open={open}
          onOpenChange={(next) => {
            isOpen = next;
            act(() => {
              renderDrawer(next);
            });
          }}
        >
          <DrawerContent>
            <DrawerTitle>评论</DrawerTitle>
          </DrawerContent>
        </Drawer>
      );
    };

    act(() => {
      renderDrawer(true);
    });

    expect(useExitLayerStore.getState().stack).toHaveLength(1);
    document.body.style.pointerEvents = "none";

    await act(async () => {
      useExitLayerStore.getState().handleExit();
    });

    expect(isOpen).toBe(false);
    expect(document.body.style.pointerEvents).not.toBe("none");

    const overlay = document.body.querySelector(
      '[data-slot="drawer-overlay"]'
    ) as HTMLElement | null;
    if (overlay) {
      expect(overlay.style.pointerEvents).toBe("none");
    }
    const content = document.body.querySelector(
      '[data-slot="drawer-content"]'
    ) as HTMLElement | null;
    if (content) {
      expect(content.style.pointerEvents).toBe("none");
    }
  });

  it("抽屉内/遮罩上的触摸不截断原生冒泡到 document，点击遮罩关闭抽屉", async () => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    const onOpenChange = vi.fn();
    const docTouchStart = vi.fn();
    document.addEventListener("touchstart", docTouchStart);

    try {
      act(() => {
        root!.render(
          <Drawer open onOpenChange={onOpenChange}>
            <DrawerContent>
              <DrawerTitle>评论</DrawerTitle>
              <div data-testid="comment-row">评论内容</div>
            </DrawerContent>
          </Drawer>
        );
      });

      const content = document.body.querySelector(
        '[data-slot="drawer-content"]'
      ) as HTMLElement;
      const inner = document.body.querySelector(
        '[data-testid="comment-row"]'
      ) as HTMLElement;
      const overlay = document.body.querySelector(
        '[data-slot="drawer-overlay"]'
      ) as HTMLElement;
      expect(content && inner && overlay).toBeTruthy();

      // 必须冒泡到 document：react-remove-scroll 依赖 document 的 touchstart 记录起点，
      // 被截断后它会把抽屉内列表的 touchmove 全部 preventDefault（评论无法滚动）
      act(() => {
        inner.dispatchEvent(new Event("touchstart", { bubbles: true }));
      });
      expect(docTouchStart).toHaveBeenCalledTimes(1);

      // 外层手势/长按改为按来源判定，浮层内的目标都要能被识别出来
      expect(isInsideOverlayLayer(inner)).toBe(true);
      expect(isInsideOverlayLayer(content)).toBe(true);
      expect(isInsideOverlayLayer(overlay)).toBe(true);
      expect(isInsideOverlayLayer(document.body)).toBe(false);

      act(() => {
        overlay.click();
      });
      expect(onOpenChange).toHaveBeenCalledWith(false);
    } finally {
      document.removeEventListener("touchstart", docTouchStart);
    }
  });

  it("打开态下组件直接卸载时也立即清除 body 上的 pointer-events 拦截", async () => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);

    act(() => {
      root!.render(
        <Drawer open onOpenChange={vi.fn()}>
          <DrawerContent>
            <DrawerTitle>菜单</DrawerTitle>
          </DrawerContent>
        </Drawer>
      );
    });

    document.body.style.pointerEvents = "none";

    await act(async () => {
      root!.unmount();
      root = undefined;
    });

    expect(document.body.style.pointerEvents).not.toBe("none");
  });
});
