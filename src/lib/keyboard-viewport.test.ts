import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  bindKeyboardViewport,
  keyboardLift,
  keyboardViewportPatch,
} from "./keyboard-viewport";

describe("keyboardViewportPatch", () => {
  it("does nothing when the keyboard is closed", () => {
    expect(keyboardViewportPatch(800, 800, 0)).toBeNull();
  });

  it("ignores a short navigation-bar overlap", () => {
    expect(keyboardViewportPatch(800, 760, 0)).toBeNull();
  });

  it("shrinks the shell when the keyboard covers the bottom", () => {
    expect(keyboardViewportPatch(800, 420, 0)).toEqual({
      height: 420,
      translateY: 0,
    });
  });

  it("pulls the shell back down when the page was panned upward", () => {
    expect(keyboardViewportPatch(800, 420, 96)).toEqual({
      height: 420,
      translateY: 96,
    });
  });
});

describe("keyboardLift", () => {
  it("does not move anything when the keyboard is closed", () => {
    expect(keyboardLift(800, null, 800)).toBe(0);
  });

  it("lifts by the shell shrink when the window was not resized (edge-to-edge)", () => {
    // Android 15+：innerHeight 仍是全屏 800，壳层被缩到 420
    expect(keyboardLift(800, { height: 420, translateY: 0 }, 800)).toBe(380);
  });

  it("lifts by the window compression when adjustResize shrank the window", () => {
    // Android 14 及以下：窗口本身缩到 420，壳层没被 patch
    expect(keyboardLift(800, null, 420)).toBe(380);
  });

  it("keeps the full lift on pan so the bars stay hidden behind the keyboard", () => {
    // visualViewport 被 pan 后不能把 lift 减掉，否则播放条/导航栏会从键盘后冒出来
    expect(keyboardLift(800, { height: 420, translateY: 96 }, 800)).toBe(380);
  });
});

describe("bindKeyboardViewport", () => {
  let shell: HTMLDivElement;
  let cleanup: (() => void) | undefined;
  let listeners: Record<string, Array<() => void>>;
  const originalVisualViewport = window.visualViewport;
  const originalInnerHeight = window.innerHeight;

  beforeEach(() => {
    listeners = {};
    shell = document.createElement("div");
    const tabBar = document.createElement("div");
    tabBar.setAttribute("data-kb-tabbar", "");
    Object.defineProperty(tabBar, "offsetHeight", {
      configurable: true,
      value: 72,
    });
    shell.appendChild(tabBar);
    document.body.appendChild(shell);

    Object.defineProperty(window, "innerHeight", {
      configurable: true,
      writable: true,
      value: 800,
    });
    Object.defineProperty(window, "visualViewport", {
      configurable: true,
      value: {
        height: 800,
        offsetTop: 0,
        addEventListener: vi.fn((name: string, fn: () => void) => {
          listeners[name] = listeners[name] ?? [];
          listeners[name].push(fn);
        }),
        removeEventListener: vi.fn(),
      },
    });
  });

  afterEach(() => {
    cleanup?.();
    shell.remove();
    Object.defineProperty(window, "innerHeight", {
      configurable: true,
      writable: true,
      value: originalInnerHeight,
    });
    Object.defineProperty(window, "visualViewport", {
      configurable: true,
      value: originalVisualViewport,
    });
  });

  it("键盘弹出时透明隐藏底栏羽化遮罩，收起时恢复", () => {
    cleanup = bindKeyboardViewport(shell);
    expect(
      document.documentElement.style.getPropertyValue("--kb-scrim-opacity")
    ).toBe("1");

    Object.assign(window.visualViewport!, { height: 460, offsetTop: 0 });
    listeners.resize?.forEach((fn) => fn());

    expect(
      document.documentElement.style.getPropertyValue("--kb-scrim-opacity")
    ).toBe("0");
    expect(document.documentElement.style.getPropertyValue("--kb-bar-h")).toBe(
      "72px"
    );

    Object.assign(window.visualViewport!, { height: 800, offsetTop: 0 });
    listeners.resize?.forEach((fn) => fn());

    expect(
      document.documentElement.style.getPropertyValue("--kb-scrim-opacity")
    ).toBe("1");
  });
});
