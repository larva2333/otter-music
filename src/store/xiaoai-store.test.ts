import { beforeEach, describe, expect, it } from "vitest";
import { useXiaoAiStore } from "./xiaoai-store";

describe("useXiaoAiStore", () => {
  beforeEach(() => {
    useXiaoAiStore.getState().logout();
  });

  it("selects first device automatically when devices are set", () => {
    useXiaoAiStore.getState().setDevices([
      { deviceID: "d1", name: "小爱音箱", hardware: "LX04" },
      { deviceID: "d2", name: "小爱Pro", hardware: "S12" },
    ]);
    expect(useXiaoAiStore.getState().selectedDeviceId).toBe("d1");
  });

  it("resets casting state on logout or disable", () => {
    const store = useXiaoAiStore.getState();
    store.setAuth({ userId: "123", serviceToken: "tok" });
    store.setSelectedDeviceId("d1");
    store.setCastEnabled(true);
    store.setCastingState("playing");

    store.setCastEnabled(false);
    expect(useXiaoAiStore.getState().castingState).toBe("idle");

    store.setCastEnabled(true);
    store.logout();
    expect(useXiaoAiStore.getState().auth).toBeNull();
    expect(useXiaoAiStore.getState().castEnabled).toBe(false);
    expect(useXiaoAiStore.getState().devices).toEqual([]);
  });
});
