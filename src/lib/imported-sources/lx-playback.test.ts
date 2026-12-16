import { afterEach, describe, expect, it, vi } from "vitest";

const { probeDetailMock, sourcesState } = vi.hoisted(() => ({
  probeDetailMock: vi.fn(),
  sourcesState: {
    sources: [] as Array<{
      id: string;
      name: string;
      kind: "lx";
      enabled: boolean;
      visible: boolean;
      script: string;
      sourceCode: string;
    }>,
  },
}));

vi.mock("./store", () => ({
  useImportedSourcesStore: {
    getState: () => sourcesState,
  },
}));

vi.mock("@/lib/utils/media-probe", () => ({
  probeMediaDetail: (...args: unknown[]) => probeDetailMock(...args),
}));

import { resolveViaLxPlayback, upgradeLxUrlToHttps } from "./lx-playback";
import { clearLxRuntime } from "./lx-sandbox";

describe("resolveViaLxPlayback", () => {
  afterEach(() => {
    sourcesState.sources.forEach((s) => clearLxRuntime(s.id));
    sourcesState.sources = [];
    vi.clearAllMocks();
  });

  it("个别源慢初始化时不阻塞已就绪的快源并发取链", async () => {
    probeDetailMock.mockResolvedValue({
      reachable: "ok",
      totalBytes: 3_500_000,
    });

    const slowId = "lx_slow_init_" + Math.random().toString(36).slice(2);
    const fastId = "lx_fast_ready_" + Math.random().toString(36).slice(2);

    sourcesState.sources = [
      {
        id: slowId,
        name: "慢启动源",
        kind: "lx",
        enabled: true,
        visible: true,
        sourceCode: "wy",
        // 永不 send(inited)，若全局阻塞会硬等 1500ms
        script: `globalThis.lx.on(globalThis.lx.EVENT_NAMES.request, () => null);`,
      },
      {
        id: fastId,
        name: "快源",
        kind: "lx",
        enabled: true,
        visible: true,
        sourceCode: "tx",
        script: `
          const { EVENT_NAMES, on, send } = globalThis.lx;
          on(EVENT_NAMES.request, () => ({ url: 'https://ws.stream.qqmusic.qq.com/fast.m4a' }));
          send(EVENT_NAMES.inited, { sources: { tx: { name: 'QQ', actions: ['musicUrl'], qualitys: ['320k'] } } });
        `,
      },
    ];

    const start = Date.now();
    const res = await resolveViaLxPlayback(
      {
        id: "qq_mid1",
        name: "七里香",
        artist: ["周杰伦"],
        album: "七里香",
        pic_id: "",
        url_id: "mid1",
        lyric_id: "mid1",
        source: "qq",
      },
      320
    );
    const elapsed = Date.now() - start;

    expect(res?.url).toBe("https://ws.stream.qqmusic.qq.com/fast.m4a");
    // 不会被慢启动源的 1500ms waitInited 拖慢
    expect(elapsed).toBeLessThan(800);
  });
});

describe("upgradeLxUrlToHttps", () => {
  it("把 QQ 音乐 CDN 的 http 直链升级为 https", () => {
    expect(
      upgradeLxUrlToHttps(
        "http://ws.stream.qqmusic.qq.com/F000002A6j2q1tdUUP.flac?vkey=abc"
      )
    ).toBe("https://ws.stream.qqmusic.qq.com/F000002A6j2q1tdUUP.flac?vkey=abc");
  });

  it("覆盖网易云、酷狗、酷我、咪咕等已知 CDN", () => {
    expect(upgradeLxUrlToHttps("http://m701.music.126.net/a.mp3")).toBe(
      "https://m701.music.126.net/a.mp3"
    );
    expect(upgradeLxUrlToHttps("http://trackercdn.kugou.com/b.mp3")).toBe(
      "https://trackercdn.kugou.com/b.mp3"
    );
    expect(upgradeLxUrlToHttps("http://sycdn.kuwo.cn/c.mp3")).toBe(
      "https://sycdn.kuwo.cn/c.mp3"
    );
    expect(upgradeLxUrlToHttps("http://freetyst.nf.migu.cn/d.mp3")).toBe(
      "https://freetyst.nf.migu.cn/d.mp3"
    );
  });

  it("未知域名保持原样，避免把不支持 https 的源升级后打死", () => {
    expect(upgradeLxUrlToHttps("http://music.example.com/a.mp3")).toBe(
      "http://music.example.com/a.mp3"
    );
  });

  it("https 与非法地址原样返回", () => {
    expect(upgradeLxUrlToHttps("https://ws.stream.qqmusic.qq.com/a.mp3")).toBe(
      "https://ws.stream.qqmusic.qq.com/a.mp3"
    );
    expect(upgradeLxUrlToHttps("not a url")).toBe("not a url");
  });
});
