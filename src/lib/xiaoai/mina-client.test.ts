import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  isFlacStreamUrl,
  parseXiaomiCookie,
  playByUrl,
  playerSetPosition,
  shouldProxyCastUrl,
  shouldUsePlayMusicApi,
} from "./mina-client";
import { useXiaoAiStore } from "@/store/xiaoai-store";

const mockRequestMinaApi = vi.fn();
const mockRegisterCastStream = vi.fn();

vi.mock("@/plugins/xiaoai", () => ({
  isXiaoAiSupported: () => true,
  XiaoAi: {
    requestMinaApi: (...args: unknown[]) => mockRequestMinaApi(...args),
    registerCastStream: (...args: unknown[]) => mockRegisterCastStream(...args),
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
});
