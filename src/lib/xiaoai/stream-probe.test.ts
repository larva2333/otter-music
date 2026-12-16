import { beforeEach, describe, expect, it, vi } from "vitest";
import { clearStreamProbeCache, probeStreamUrl } from "./stream-probe";

const mockProbeStreamUrl = vi.fn();

vi.mock("@/plugins/xiaoai", () => ({
  isXiaoAiSupported: () => true,
  XiaoAi: {
    probeStreamUrl: (...args: unknown[]) => mockProbeStreamUrl(...args),
  },
}));

describe("stream-probe", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    clearStreamProbeCache();
  });

  it("bypasses native HTTP probe for Capacitor localhost files and loopback urls", async () => {
    await expect(
      probeStreamUrl(
        "https://localhost/_capacitor_file_/storage/emulated/0/Music/a.flac"
      )
    ).resolves.toEqual({ ok: true, status: 200 });
    await expect(
      probeStreamUrl("http://127.0.0.1:8765/proxy?url=test")
    ).resolves.toEqual({ ok: true, status: 200 });
    await expect(probeStreamUrl("http://[::1]:8080/a.mp3")).resolves.toEqual({
      ok: true,
      status: 200,
    });

    expect(mockProbeStreamUrl).not.toHaveBeenCalled();
  });

  it("deduplicates concurrent native probes for the same public stream url", async () => {
    mockProbeStreamUrl.mockResolvedValueOnce({ ok: true, status: 200 });

    const [r1, r2] = await Promise.all([
      probeStreamUrl("https://cdn.example.com/song.mp3"),
      probeStreamUrl("https://cdn.example.com/song.mp3"),
    ]);

    expect(r1).toEqual({ ok: true, status: 200 });
    expect(r2).toEqual({ ok: true, status: 200 });
    expect(mockProbeStreamUrl).toHaveBeenCalledTimes(1);
  });
});
