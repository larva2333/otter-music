import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { useXiaoAiStore } from "@/store/xiaoai-store";

const { drawerState, fetchProfileMock } = vi.hoisted(() => ({
  drawerState: { lastOpen: false },
  fetchProfileMock: vi.fn(),
}));

vi.mock("@/lib/api/config", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/config")>()),
  get IS_NATIVE() {
    return true;
  },
}));

vi.mock("@/lib/xiaoai/mina-client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/xiaoai/mina-client")>()),
  fetchXiaomiUserProfile: fetchProfileMock,
}));

vi.mock("@/components/XiaoAiCastDrawer", () => ({
  XiaoAiCastDrawer: ({ open }: { open: boolean }) => {
    drawerState.lastOpen = open;
    return open ? <div data-testid="xiaoai-drawer">drawer</div> : null;
  },
}));

import { XiaoAiSetting } from "./XiaoAiSetting";

describe("XiaoAiSetting", () => {
  let container: HTMLDivElement | undefined;
  let root: Root | undefined;

  beforeEach(() => {
    (
      globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
    ).IS_REACT_ACT_ENVIRONMENT = true;
    vi.clearAllMocks();
    drawerState.lastOpen = false;
    fetchProfileMock.mockResolvedValue(null);
    useXiaoAiStore.setState({
      auth: null,
      devices: [],
      selectedDeviceId: null,
      castEnabled: false,
    });
  });

  afterEach(() => {
    if (root) {
      act(() => {
        root?.unmount();
      });
    }
    container?.remove();
    root = undefined;
    container = undefined;
  });

  const renderSetting = async () => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => {
      root!.render(<XiaoAiSetting />);
      await Promise.resolve();
    });
  };

  it("未登录时标题显示小米账号并渲染居中对齐的登录按钮", async () => {
    await renderSetting();

    expect(container?.textContent).toContain("小米账号");
    const loginBtn = Array.from(container!.querySelectorAll("button")).find(
      (b) => b.textContent?.trim() === "登录"
    );
    expect(loginBtn).toBeTruthy();
    expect(loginBtn?.parentElement?.className).toContain("w-8");
    expect(loginBtn?.parentElement?.className).toContain("justify-center");

    act(() => {
      loginBtn!.click();
    });
    expect(drawerState.lastOpen).toBe(true);
  });

  it("登录后仍显示小米账号标题，自动回填昵称与头像并在同宽居中槽展示", async () => {
    fetchProfileMock.mockResolvedValueOnce({
      nickname: "张鹏",
      avatarUrl: "https://cdn.example.com/avatar.jpg",
    });
    useXiaoAiStore.setState({
      auth: { userId: "1428195422", serviceToken: "tok" },
      devices: [
        {
          deviceID: "d1",
          name: "小爱音箱",
          hardware: "L05C",
        },
      ],
      selectedDeviceId: "d1",
      castEnabled: false,
    });

    await renderSetting();

    expect(fetchProfileMock).toHaveBeenCalledWith("1428195422");
    expect(container?.textContent).toContain("小米账号");
    expect(container?.textContent).toContain("张鹏 · 小爱音箱");
    expect(
      Array.from(container!.querySelectorAll("button")).find(
        (b) => b.textContent?.trim() === "登录"
      )
    ).toBeUndefined();

    const avatar = container?.querySelector(
      '[data-slot="avatar"]'
    ) as HTMLElement | null;
    expect(avatar).toBeTruthy();
    expect(avatar?.parentElement?.className).toContain("w-8");
    expect(avatar?.parentElement?.className).toContain("justify-center");
    expect(avatar?.textContent).toBe("张");

    act(() => {
      avatar!.click();
    });
    expect(drawerState.lastOpen).toBe(true);
  });
});
