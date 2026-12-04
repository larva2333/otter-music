import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { Drawer, DrawerContent, DrawerTitle } from "./drawer";
import { useExitLayerStore } from "@/hooks/useExitLayer";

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
});
