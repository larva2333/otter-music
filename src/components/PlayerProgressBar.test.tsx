import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { PlayerProgressBar } from "./PlayerProgressBar";
import { useMusicStore } from "@/store/music-store";

vi.mock("idb-keyval", () => ({
  get: vi.fn(() => Promise.resolve(undefined)),
  set: vi.fn(() => Promise.resolve()),
  del: vi.fn(() => Promise.resolve()),
}));

describe("PlayerProgressBar", () => {
  let root: Root | undefined;
  let container: HTMLDivElement | undefined;

  beforeEach(() => {
    (
      globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
    ).IS_REACT_ACT_ENVIRONMENT = true;
    useMusicStore.setState({
      currentAudioTime: 125,
      duration: 300,
      isLoading: false,
    });
  });

  afterEach(() => {
    if (root) {
      act(() => root?.unmount());
    }
    container?.remove();
    document.body.innerHTML = "";
    root = undefined;
    container = undefined;
    vi.restoreAllMocks();
  });

  const render = (
    props?: Partial<React.ComponentProps<typeof PlayerProgressBar>>
  ) => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    act(() => {
      root!.render(<PlayerProgressBar {...props} />);
    });
    return container;
  };

  it("renders current time and total duration", () => {
    const el = render();
    const text = el.textContent ?? "";
    expect(text).toContain("2:05");
    expect(text).toContain("5:00");
  });

  it("缓冲中把进度小球替换成转圈 loading", () => {
    vi.useFakeTimers();
    try {
      const el = render();
      const thumb = () =>
        el.querySelector<HTMLElement>('[data-testid="player-progress-thumb"]')!;

      expect(thumb().querySelector('[role="status"]')).toBeNull();

      act(() => {
        useMusicStore.setState({ isLoading: true });
      });
      // 300ms 以内的短闪不显示
      act(() => vi.advanceTimersByTime(299));
      expect(thumb().querySelector('[role="status"]')).toBeNull();

      act(() => vi.advanceTimersByTime(1));
      const spinner = thumb().querySelector<HTMLElement>('[role="status"]')!;
      expect(spinner).not.toBeNull();
      expect(spinner.getAttribute("aria-label")).toBe("加载中");
      expect(spinner.getAttribute("class")).toContain("animate-spin");
      expect(spinner.querySelectorAll("line")).toHaveLength(12);
      expect(thumb().className).toContain("opacity-100");

      act(() => {
        useMusicStore.setState({ isLoading: false });
      });
      expect(thumb().querySelector('[role="status"]')).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });
});
