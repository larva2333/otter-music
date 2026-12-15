import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createRoot, type Root } from "react-dom/client";
import { act } from "react";
import { useDirectCastLongPress } from "./useDirectCastLongPress";
import { useXiaoAiStore } from "@/store/xiaoai-store";

vi.mock("@/lib/storage-adapter", () => ({
  idbStorage: {
    getItem: vi.fn(),
    setItem: vi.fn(),
    removeItem: vi.fn(),
  },
}));

vi.mock("react-hot-toast", () => ({
  default: Object.assign(vi.fn(), {
    success: vi.fn(),
    error: vi.fn(),
    dismiss: vi.fn(),
  }),
}));

describe("useDirectCastLongPress", () => {
  let root: Root | undefined;
  let container: HTMLDivElement | undefined;
  let opened = 0;

  function Harness() {
    const handlers = useDirectCastLongPress(() => {
      opened += 1;
    });
    return (
      <button type="button" data-testid="cast" {...handlers}>
        cast
      </button>
    );
  }

  const touch = (type: string, x = 10, y = 10) => {
    const ev = new Event(type, { bubbles: true, cancelable: true });
    Object.defineProperty(ev, "touches", {
      value:
        type === "touchend" || type === "touchcancel"
          ? []
          : [{ clientX: x, clientY: y }],
    });
    return ev;
  };

  beforeEach(() => {
    (
      globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
    ).IS_REACT_ACT_ENVIRONMENT = true;
    vi.useFakeTimers();
    opened = 0;
    useXiaoAiStore.setState({
      auth: { userId: "u1", serviceToken: "tok" },
      devices: [{ deviceID: "d1", name: "小爱音箱", hardware: "L05C" }],
      selectedDeviceId: "d1",
      castEnabled: false,
    });
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    act(() => {
      root!.render(<Harness />);
    });
  });

  afterEach(() => {
    act(() => root?.unmount());
    container?.remove();
    vi.useRealTimers();
  });

  const button = () =>
    container!.querySelector('[data-testid="cast"]') as HTMLButtonElement;

  it("长按直接切换投放，松开后补发的 click 不会再打开抽屉", () => {
    act(() => {
      button().dispatchEvent(touch("touchstart"));
    });
    expect(useXiaoAiStore.getState().castEnabled).toBe(false);

    act(() => {
      vi.advanceTimersByTime(600);
    });
    expect(useXiaoAiStore.getState().castEnabled).toBe(true);

    act(() => {
      button().dispatchEvent(touch("touchend"));
      button().click();
    });
    expect(opened).toBe(0);
    expect(useXiaoAiStore.getState().castEnabled).toBe(true);
  });

  it("轻点仍打开投放抽屉", () => {
    act(() => {
      button().dispatchEvent(touch("touchstart"));
      button().dispatchEvent(touch("touchend"));
    });
    expect(useXiaoAiStore.getState().castEnabled).toBe(false);
    act(() => {
      button().click();
    });
    expect(opened).toBe(1);
  });

  it("未登录时长按提示并打开抽屉而非切换投放", () => {
    act(() => {
      useXiaoAiStore.setState({ auth: null });
    });
    act(() => {
      button().dispatchEvent(touch("touchstart"));
      vi.advanceTimersByTime(600);
    });
    expect(useXiaoAiStore.getState().castEnabled).toBe(false);
    expect(opened).toBe(1);
  });
});
