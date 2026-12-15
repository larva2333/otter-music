import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createRoot } from "react-dom/client";
import { act } from "react";
import { CastVolumeHud } from "./CastVolumeHud";
import { useXiaoAiStore } from "@/store/xiaoai-store";

describe("CastVolumeHud", () => {
  let container: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;

  beforeEach(() => {
    (
      globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
    ).IS_REACT_ACT_ENVIRONMENT = true;
    vi.useFakeTimers();
    useXiaoAiStore.setState({
      castEnabled: true,
      speakerVolume: 40,
      castingState: "playing",
    });
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    act(() => {
      root.render(<CastVolumeHud />);
    });
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
    useXiaoAiStore.setState({
      castEnabled: false,
      speakerVolume: null,
      castingState: "idle",
    });
    vi.useRealTimers();
  });

  const hud = () =>
    container.querySelector("[data-cast-volume-hud]") as HTMLElement | null;

  it("shows the side volume indicator on hardware volume keys and auto hides", () => {
    expect(hud()?.dataset.visible).toBe("false");

    act(() => {
      window.dispatchEvent(
        new CustomEvent("otter:cast-volume-key", { detail: { direction: 1 } })
      );
    });
    expect(hud()?.dataset.visible).toBe("true");
    expect(hud()?.textContent).toContain("40%");

    // 音量变化后 UI 跟随 store 更新
    act(() => {
      useXiaoAiStore.setState({ speakerVolume: 65 });
      window.dispatchEvent(
        new CustomEvent("otter:cast-volume-key", { detail: { direction: 1 } })
      );
    });
    expect(hud()?.textContent).toContain("65%");
    expect(hud()?.getAttribute("aria-label")).toBe("音箱音量 65%");

    act(() => {
      vi.advanceTimersByTime(1600);
    });
    expect(hud()?.dataset.visible).toBe("false");
  });

  it("uses the speaker icon and shows muted state at volume 0", () => {
    act(() => {
      useXiaoAiStore.setState({ speakerVolume: 0 });
      window.dispatchEvent(
        new CustomEvent("otter:cast-volume-key", { detail: { direction: -1 } })
      );
    });
    expect(hud()?.dataset.visible).toBe("true");
    expect(container.querySelector("svg.lucide-speaker")).not.toBeNull();
    expect(hud()?.textContent).toContain("静音");
    expect(hud()?.getAttribute("aria-label")).toBe("音箱已静音");
    // 提示位置靠近实体音量键：显示在屏幕右侧偏上
    expect(container.querySelector(".top-\\[30\\%\\]")).not.toBeNull();
  });

  it("ignores volume keys when not casting and hides when casting stops", () => {
    act(() => {
      useXiaoAiStore.setState({ castEnabled: false });
    });
    act(() => {
      window.dispatchEvent(
        new CustomEvent("otter:cast-volume-key", { detail: { direction: 1 } })
      );
    });
    expect(hud()?.dataset.visible).toBe("false");

    act(() => {
      useXiaoAiStore.setState({ castEnabled: true });
      window.dispatchEvent(
        new CustomEvent("otter:cast-volume-key", { detail: { direction: 1 } })
      );
    });
    expect(hud()?.dataset.visible).toBe("true");

    act(() => {
      useXiaoAiStore.setState({ castEnabled: false });
    });
    expect(hud()?.dataset.visible).toBe("false");
  });
});
