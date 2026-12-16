import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  fetchXiaomiUserProfile,
  getCastStreamStatus,
  isDirectCastableUrl,
  isFlacStreamUrl,
  isFlacUnsupportedHardware,
  parseXiaomiCookie,
  playByUrl,
  playerSetPosition,
  prepareCastStream,
  shouldProxyCastUrl,
  shouldUsePlayMusicApi,
  supportsCastStartOffset,
} from "./mina-client";
import { useXiaoAiStore } from "@/store/xiaoai-store";

const mockRequestMinaApi = vi.fn();
const mockRegisterCastStream = vi.fn();
const mockGetCastStreamStatus = vi.fn();

vi.mock("@/plugins/xiaoai", () => ({
  isXiaoAiSupported: () => true,
  isCastStreamStatusSupported: () => true,
  XiaoAi: {
    requestMinaApi: (...args: unknown[]) => mockRequestMinaApi(...args),
    registerCastStream: (...args: unknown[]) => mockRegisterCastStream(...args),
    getCastStreamStatus: (...args: unknown[]) =>
      mockGetCastStreamStatus(...args),
  },
}));

describe("mina-client", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useXiaoAiStore.getState().logout();
  });

  it("parseXiaomiCookie extracts userId, serviceToken and passToken", () => {
    const parsed = parseXiaomiCookie(
      "deviceId=DEV123; userId=10086; serviceToken=tok_abc; passToken=pass_xyz"
    );
    expect(parsed).toEqual({
      userId: "10086",
      serviceToken: "tok_abc",
      passToken: "pass_xyz",
      deviceId: "DEV123",
    });

    expect(parseXiaomiCookie("userId=10086")).toBeNull();
    expect(parseXiaomiCookie("")).toBeNull();
  });

  it("parseXiaomiCookie ignores EXPIRED cookies and falls back to cUserId", () => {
    const parsed = parseXiaomiCookie(
      "userId=10086; serviceToken=tok_real; userId=EXPIRED; serviceToken=EXPIRED"
    );
    expect(parsed).toEqual({
      userId: "10086",
      serviceToken: "tok_real",
      passToken: undefined,
      deviceId: undefined,
    });

    const withCUserId = parseXiaomiCookie(
      "cUserId=enc_uid_123; serviceToken=tok_real"
    );
    expect(withCUserId).toEqual({
      userId: "enc_uid_123",
      serviceToken: "tok_real",
      passToken: undefined,
      deviceId: undefined,
    });
  });

  it("shouldUsePlayMusicApi matches known hardware and force flag", () => {
    expect(shouldUsePlayMusicApi("LX04")).toBe(true);
    expect(shouldUsePlayMusicApi("lx05")).toBe(true);
    expect(shouldUsePlayMusicApi("S12")).toBe(false);
    expect(shouldUsePlayMusicApi("S12", true)).toBe(true);
  });

  it("shouldProxyCastUrl detects local files and localhost urls", () => {
    expect(shouldProxyCastUrl("file:///sdcard/a.mp3", false)).toBe(true);
    expect(shouldProxyCastUrl("content://media/external/audio/1", false)).toBe(
      true
    );
    expect(shouldProxyCastUrl("http://127.0.0.1:8765/proxy?url=a", false)).toBe(
      true
    );
    expect(shouldProxyCastUrl("https://cdn.example.com/song.mp3", false)).toBe(
      false
    );
    expect(shouldProxyCastUrl("https://cdn.example.com/song.mp3", true)).toBe(
      true
    );
  });

  it("playByUrl uses player_play_url for standard devices and player_play_music for LX04", async () => {
    useXiaoAiStore.getState().setAuth({
      userId: "10086",
      serviceToken: "tok_abc",
    });
    mockRequestMinaApi.mockResolvedValue({
      status: 200,
      raw: '{"code":0,"data":{}}',
      data: { code: 0, data: {} },
    });

    await playByUrl("did-1", "https://example.com/a.mp3", "S12");
    expect(mockRequestMinaApi).toHaveBeenLastCalledWith(
      expect.objectContaining({
        method: "POST",
        path: "/remote/ubus",
        body: expect.objectContaining({
          deviceId: "did-1",
          method: "player_play_url",
          path: "mediaplayer",
        }),
      })
    );

    await playByUrl("did-2", "https://example.com/b.mp3", "LX04");
    expect(mockRequestMinaApi).toHaveBeenLastCalledWith(
      expect.objectContaining({
        method: "POST",
        path: "/remote/ubus",
        body: expect.objectContaining({
          deviceId: "did-2",
          method: "player_play_music",
          path: "mediaplayer",
        }),
      })
    );
  });

  it("isFlacStreamUrl detects flac urls and audioFormat markers", () => {
    expect(
      isFlacStreamUrl(
        "https://car-lv.kuwo.cn/trackmedia/F000002xsKrW1iGT4Q.flac?bitrate$2000&format$flac"
      )
    ).toBe(true);
    expect(isFlacStreamUrl("https://cdn.example.com/song?format=flac")).toBe(
      true
    );
    expect(isFlacStreamUrl("https://cdn.example.com/song.mp3", "flac")).toBe(
      true
    );
    expect(isFlacStreamUrl("https://cdn.example.com/song.mp3", "mp3")).toBe(
      false
    );
  });

  it("playerSetPosition sends player_set_position with millisecond offset", async () => {
    useXiaoAiStore.getState().setAuth({
      userId: "10086",
      serviceToken: "tok_abc",
    });
    mockRequestMinaApi.mockResolvedValue({
      status: 200,
      raw: '{"code":0,"data":{}}',
      data: { code: 0, data: {} },
    });

    await playerSetPosition("did-1", 42500.4);
    expect(mockRequestMinaApi).toHaveBeenLastCalledWith(
      expect.objectContaining({
        method: "POST",
        path: "/remote/ubus",
        body: expect.objectContaining({
          deviceId: "did-1",
          method: "player_set_position",
          path: "mediaplayer",
          message: JSON.stringify({ position: 42500, media: "app_ios" }),
        }),
      })
    );
  });

  it("isDirectCastableUrl accepts public http/https and rejects loopback or local urls", () => {
    expect(isDirectCastableUrl("https://cdn.example.com/song.mp3")).toBe(true);
    expect(isDirectCastableUrl("http://cdn.example.com/song.mp3")).toBe(true);
    expect(isDirectCastableUrl("http://127.0.0.1:8765/proxy?url=a")).toBe(
      false
    );
    expect(
      isDirectCastableUrl("https://localhost/_capacitor_file_/a.mp3")
    ).toBe(false);
    expect(isDirectCastableUrl("file:///sdcard/a.mp3")).toBe(false);
    expect(isDirectCastableUrl("content://media/external/audio/1")).toBe(false);
  });

  it("prepareCastStream handles direct, proxy, and bypassProxy modes", async () => {
    mockRegisterCastStream.mockResolvedValue({
      proxyUrl: "http://192.168.1.10:8766/cast/abc.mp3",
      lanIp: "192.168.1.10",
      port: 8766,
      streamId: "abc",
      vpnActive: true,
    });

    const direct = await prepareCastStream(
      "https://cdn.example.com/a.mp3",
      false
    );
    expect(direct).toEqual({
      url: "https://cdn.example.com/a.mp3",
      viaProxy: false,
    });

    const proxied = await prepareCastStream(
      "https://cdn.example.com/a.mp3",
      true
    );
    expect(proxied).toEqual({
      url: "http://192.168.1.10:8766/cast/abc.mp3",
      viaProxy: true,
      streamId: "abc",
      vpnActive: true,
    });

    const bypassed = await prepareCastStream(
      "https://cdn.example.com/a.mp3",
      true,
      { startRatio: 0.5, forceNewStream: true, bypassProxy: true }
    );
    expect(bypassed).toEqual({
      url: "https://cdn.example.com/a.mp3",
      viaProxy: false,
    });
  });

  it("getCastStreamStatus forwards stream status and safely swallows errors", async () => {
    mockGetCastStreamStatus.mockResolvedValueOnce({
      exists: true,
      requestCount: 0,
      lastUpstreamStatus: 0,
      lastError: null,
      vpnActive: true,
      proxyRunning: true,
    });
    expect(await getCastStreamStatus("abc")).toEqual({
      exists: true,
      requestCount: 0,
      lastUpstreamStatus: 0,
      lastError: null,
      vpnActive: true,
      proxyRunning: true,
    });

    mockGetCastStreamStatus.mockRejectedValueOnce(new Error("unimplemented"));
    expect(await getCastStreamStatus("abc")).toBeNull();
  });

  it("forces proxy registration with transcodeFlac for unsupported hardware", async () => {
    expect(isFlacUnsupportedHardware("L05C")).toBe(true);
    expect(isFlacUnsupportedHardware("S12")).toBe(false);
    expect(isFlacUnsupportedHardware("S12", true)).toBe(true);
    expect(
      supportsCastStartOffset("https://cdn.example.com/a.flac", "flac", true)
    ).toBe(true);

    mockRegisterCastStream.mockResolvedValueOnce({
      proxyUrl: "http://192.168.1.10:8766/cast/f1.m4a",
      lanIp: "192.168.1.10",
      port: 8766,
      streamId: "f1",
      vpnActive: false,
    });

    const prepared = await prepareCastStream(
      "https://cdn.example.com/song.FLAC",
      false,
      { transcodeFlac: true, startRatio: 0.25, startTimeMs: 50000 }
    );
    expect(mockRegisterCastStream).toHaveBeenCalledWith({
      url: "https://cdn.example.com/song.FLAC",
      startRatio: 0.25,
      startTimeMs: 50000,
      transcodeFlac: true,
    });
    expect(prepared.url).toBe("http://192.168.1.10:8766/cast/f1.m4a");
    expect(prepared.viaProxy).toBe(true);
  });

  it("fetchXiaomiUserProfile fetches nickname and https avatar for numeric userId", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        code: 0,
        data: {
          list: [
            {
              userId: 1428195422,
              miliaoNick: "测试用户",
              miliaoIcon: "http://cdn.cnbj1.fds.api.mi-img.com/avatar.jpg",
            },
          ],
        },
      }),
    } as Response);

    try {
      await expect(
        fetchXiaomiUserProfile("cUserId_encrypted")
      ).resolves.toBeNull();
      expect(fetchSpy).not.toHaveBeenCalled();

      await expect(fetchXiaomiUserProfile("1428195422")).resolves.toEqual({
        nickname: "测试用户",
        avatarUrl: "https://cdn.cnbj1.fds.api.mi-img.com/avatar.jpg",
      });
    } finally {
      fetchSpy.mockRestore();
    }
  });
});
