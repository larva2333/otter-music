import { act, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createRoot, type Root } from "react-dom/client";
import type { MusicTrack } from "@/types/music";

const {
  getDeviceListMock,
  playerPauseMock,
  playerPlayMock,
  playerStopMock,
  playerSetVolumeMock,
  fetchProfileMock,
  toastMock,
} = vi.hoisted(() => ({
  getDeviceListMock: vi.fn(),
  playerPauseMock: vi.fn(),
  playerPlayMock: vi.fn(),
  playerStopMock: vi.fn(),
  playerSetVolumeMock: vi.fn(),
  fetchProfileMock: vi.fn(),
  toastMock: Object.assign(vi.fn(), {
    success: vi.fn(),
    error: vi.fn(),
  }),
}));

vi.mock("@/lib/storage-adapter", () => ({
  idbStorage: {
    getItem: vi.fn(),
    setItem: vi.fn(),
    removeItem: vi.fn(),
  },
}));

vi.mock("@/plugins/xiaoai", () => ({
  isXiaoAiSupported: () => true,
  XiaoAi: {
    startQrLogin: vi.fn(),
    pollQrLogin: vi.fn(),
    openScannerWithQr: vi.fn(),
  },
}));

vi.mock("@/lib/xiaoai/mina-client", () => ({
  fetchXiaomiUserProfile: fetchProfileMock,
  getDeviceList: getDeviceListMock,
  playerPause: playerPauseMock,
  playerPlay: playerPlayMock,
  playerSetVolume: playerSetVolumeMock,
  playerStop: playerStopMock,
  shouldUsePlayMusicApi: vi.fn(() => false),
}));

vi.mock("react-hot-toast", () => ({
  default: toastMock,
}));

vi.mock("@/components/ui/drawer", () => ({
  Drawer: ({ open, children }: { open: boolean; children: ReactNode }) =>
    open ? <div data-testid="mock-drawer">{children}</div> : null,
  DrawerContent: ({ children }: { children: ReactNode }) => (
    <div>{children}</div>
  ),
  DrawerHeader: ({ children }: { children: ReactNode }) => (
    <div>{children}</div>
  ),
  DrawerTitle: ({ children }: { children: ReactNode }) => <h2>{children}</h2>,
  DrawerDescription: ({ children }: { children: ReactNode }) => (
    <p>{children}</p>
  ),
}));

import { XiaoAiCastDrawer } from "./XiaoAiCastDrawer";
import { useMusicStore } from "@/store/music-store";
import { useXiaoAiStore } from "@/store/xiaoai-store";

const sampleTracks: MusicTrack[] = [
  {
    id: "t1",
    name: "稻香",
    artist: ["周杰伦"],
    album: "魔杰座",
    source: "netease",
    pic_id: "p1",
    url_id: "u1",
    lyric_id: "l1",
  },
  {
    id: "t2",
    name: "晴天",
    artist: ["周杰伦"],
    album: "叶惠美",
    source: "netease",
    pic_id: "p2",
    url_id: "u2",
    lyric_id: "l2",
  },
];

describe("XiaoAiCastDrawer speaker commands", () => {
  let container: HTMLDivElement | undefined;
  let root: Root | undefined;

  beforeEach(() => {
    if (!globalThis.ResizeObserver) {
      globalThis.ResizeObserver = class ResizeObserver {
        observe() {}
        unobserve() {}
        disconnect() {}
      };
    }
    (
      globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
    ).IS_REACT_ACT_ENVIRONMENT = true;
    vi.clearAllMocks();
    getDeviceListMock.mockResolvedValue([]);
    fetchProfileMock.mockResolvedValue(null);
    playerPauseMock.mockResolvedValue(undefined);
    playerPlayMock.mockResolvedValue(undefined);
    playerStopMock.mockResolvedValue(undefined);
    playerSetVolumeMock.mockResolvedValue(undefined);

    useXiaoAiStore.setState({
      auth: { userId: "10086", serviceToken: "tok" },
      devices: [
        {
          deviceID: "dev-1",
          name: "客厅小爱",
          hardware: "L05C",
        },
      ],
      selectedDeviceId: "dev-1",
      castEnabled: false,
      castingState: "idle",
      speakerVolume: 50,
      lastError: null,
      compatibilityMap: {},
      proxyAllStreams: false,
      voiceCommandEnabled: false,
    });

    useMusicStore.setState({
      queue: [],
      currentIndex: -1,
      isPlaying: false,
      hasUserGesture: false,
      urlRecoveryKey: 0,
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

  const renderDrawer = async () => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => {
      root!.render(<XiaoAiCastDrawer open={true} onOpenChange={vi.fn()} />);
      await Promise.resolve();
    });
  };

  const findButtonByText = (label: string) =>
    Array.from(container!.querySelectorAll("button")).find(
      (btn) => btn.textContent?.trim() === label
    );

  it("未开启投放但手机队列正在播放时，音箱指令仍显示“播放”，点击后开启投放并同步触发重投", async () => {
    useMusicStore.setState({
      queue: sampleTracks,
      currentIndex: 0,
      isPlaying: true,
      hasUserGesture: false,
      urlRecoveryKey: 3,
    });

    await renderDrawer();

    const playBtn = findButtonByText("播放");
    expect(playBtn).toBeTruthy();
    expect(findButtonByText("暂停")).toBeUndefined();

    await act(async () => {
      playBtn!.click();
      await Promise.resolve();
    });

    expect(useXiaoAiStore.getState().castEnabled).toBe(true);
    expect(useMusicStore.getState().isPlaying).toBe(true);
    expect(useMusicStore.getState().hasUserGesture).toBe(true);
    expect(useMusicStore.getState().urlRecoveryKey).toBe(4);
    expect(playerPlayMock).not.toHaveBeenCalled();
  });

  it("未开启投放且队列非空时，点击“下一首”和“上一首”会自动开启投放并同步切歌", async () => {
    useMusicStore.setState({
      queue: sampleTracks,
      currentIndex: 0,
      isPlaying: false,
      hasUserGesture: false,
    });

    await renderDrawer();

    const nextBtn = findButtonByText("下一首");
    expect(nextBtn).toBeTruthy();

    await act(async () => {
      nextBtn!.click();
      await Promise.resolve();
    });

    expect(useXiaoAiStore.getState().castEnabled).toBe(true);
    expect(useMusicStore.getState().currentIndex).toBe(1);
    expect(useMusicStore.getState().isPlaying).toBe(true);
    expect(useMusicStore.getState().hasUserGesture).toBe(true);

    const prevBtn = findButtonByText("上一首");
    expect(prevBtn).toBeTruthy();
    await act(async () => {
      prevBtn!.click();
      await Promise.resolve();
    });

    expect(useMusicStore.getState().currentIndex).toBe(0);
    expect(useMusicStore.getState().isPlaying).toBe(true);
  });

  it("未开启投放且队列为空时，点击“播放”直接控制音箱、“下一首”给提示、“停止”同步置为未播放", async () => {
    useMusicStore.setState({
      queue: [],
      currentIndex: -1,
      isPlaying: true,
    });

    await renderDrawer();

    const playBtn = findButtonByText("播放");
    const nextBtn = findButtonByText("下一首");
    const stopBtn = findButtonByText("停止");
    expect(playBtn).toBeTruthy();
    expect(nextBtn).toBeTruthy();
    expect(stopBtn).toBeTruthy();

    await act(async () => {
      playBtn!.click();
      await Promise.resolve();
    });

    expect(useXiaoAiStore.getState().castEnabled).toBe(false);
    expect(playerPlayMock).toHaveBeenCalledWith("dev-1");

    await act(async () => {
      nextBtn!.click();
      await Promise.resolve();
    });

    expect(useXiaoAiStore.getState().castEnabled).toBe(false);
    expect(toastMock).toHaveBeenCalledWith("当前播放队列为空");

    await act(async () => {
      stopBtn!.click();
      await Promise.resolve();
    });

    expect(playerStopMock).toHaveBeenCalledWith("dev-1");
    expect(useMusicStore.getState().isPlaying).toBe(false);
  });

  it("已开启投放且正在播放时按钮显示“暂停”，点击后同步暂停手机与音箱", async () => {
    useXiaoAiStore.setState({ castEnabled: true });
    useMusicStore.setState({
      queue: sampleTracks,
      currentIndex: 0,
      isPlaying: true,
    });

    await renderDrawer();

    const pauseBtn = findButtonByText("暂停");
    expect(pauseBtn).toBeTruthy();

    await act(async () => {
      pauseBtn!.click();
      await Promise.resolve();
    });

    expect(useMusicStore.getState().isPlaying).toBe(false);
    expect(useMusicStore.getState().hasUserGesture).toBe(true);
    expect(playerPauseMock).not.toHaveBeenCalled();
  });
});
