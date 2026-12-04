import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useDelayedLoading } from "./useDelayedLoading";

describe("useDelayedLoading", () => {
  let container: HTMLDivElement;
  let root: Root;

  function Probe({ loading }: { loading: boolean }) {
    const visible = useDelayedLoading(loading);
    return <div data-testid="probe" data-visible={String(visible)} />;
  }

  function isVisible() {
    return (
      container
        .querySelector('[data-testid="probe"]')
        ?.getAttribute("data-visible") === "true"
    );
  }

  function render(loading: boolean) {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    act(() => root.render(<Probe loading={loading} />));
  }

  function rerender(loading: boolean) {
    act(() => root.render(<Probe loading={loading} />));
  }

  beforeEach(() => {
    (
      globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
    ).IS_REACT_ACT_ENVIRONMENT = true;
    vi.useFakeTimers();
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    document.body.innerHTML = "";
    vi.useRealTimers();
  });

  it("短于 300ms 的缓冲不显示 loading", () => {
    render(false);
    expect(isVisible()).toBe(false);

    rerender(true);
    act(() => vi.advanceTimersByTime(200));
    expect(isVisible()).toBe(false);

    rerender(false);
    act(() => vi.advanceTimersByTime(200));
    expect(isVisible()).toBe(false);
  });

  it("持续超过 300ms 才显示，加载完立即消失", () => {
    render(false);
    rerender(true);

    act(() => vi.advanceTimersByTime(299));
    expect(isVisible()).toBe(false);

    act(() => vi.advanceTimersByTime(1));
    expect(isVisible()).toBe(true);

    rerender(false);
    expect(isVisible()).toBe(false);
  });
});
