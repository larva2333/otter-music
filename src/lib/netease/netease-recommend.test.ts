import { beforeEach, describe, expect, it, vi } from "vitest";
import type { MusicTrack } from "@/types/music";
import {
  clearRecommendMemoryCache,
  getPersonalizedRecommendSongs,
  getTrackIdentityKey,
  normalizeTrackName,
} from "./netease-recommend";

const makeTrack = (
  id: string,
  name: string,
  artist: string,
  source: MusicTrack["source"] = "_netease"
): MusicTrack => ({
  id,
  name,
  artist: [artist],
  album: "专辑",
  pic_id: id,
  url_id: id,
  lyric_id: id,
  source,
});

describe("netease-recommend", () => {
  beforeEach(() => {
    clearRecommendMemoryCache();
    vi.clearAllMocks();
  });

  it("normalizeTrackName 与 getTrackIdentityKey 规范去括号与空格", () => {
    expect(normalizeTrackName("演员 (Live)")).toBe("演员");
    expect(
      getTrackIdentityKey(makeTrack("1", "晴天（Live 版）", "周杰伦", "qq"))
    ).toBe(getTrackIdentityKey(makeTrack("2", "晴天", "周杰伦", "_netease")));
  });

  it("没有任何历史/收藏/排行记录时，首屏与换一批各自回退官方日推与随机歌单", async () => {
    const daily = [makeTrack("901", "日推歌", "歌手A")];
    const shuffled = [makeTrack("902", "换批歌", "歌手B")];
    const getDailyRecommendSongs = vi.fn().mockResolvedValue(daily);
    const getShuffledRecommendSongs = vi.fn().mockResolvedValue(shuffled);

    const first = await getPersonalizedRecommendSongs({
      batchIndex: 0,
      deps: { getDailyRecommendSongs, getShuffledRecommendSongs },
    });
    expect(first.personalized).toBe(false);
    expect(first.tracks.map((t) => t.id)).toEqual(["901"]);

    const next = await getPersonalizedRecommendSongs({
      batchIndex: 1,
      deps: { getDailyRecommendSongs, getShuffledRecommendSongs },
    });
    expect(next.personalized).toBe(false);
    expect(next.tracks.map((t) => t.id)).toEqual(["902"]);
  });

  it("按播放次数加权挑常听种子，并用多种子共现命中把最契合的歌排最前", async () => {
    const history = [
      makeTrack("10", "偶尔听一次", "路人甲"),
      makeTrack("20", "单曲循环曲A", "薛之谦"),
      makeTrack("30", "单曲循环曲B", "毛不易"),
    ];
    const playCounts = { "10": 1, "20": 12, "30": 10 };

    const sharedHit = makeTrack("200", "如果呢", "郑润泽");
    const simiFor20 = [makeTrack("201", "绅士", "薛之谦"), sharedHit];
    const simiFor30 = [sharedHit, makeTrack("301", "消愁", "毛不易")];
    const simiFor10 = [makeTrack("101", "普通推荐", "路人乙")];

    const getSimiSongs = vi.fn(async (songId: string | number) => {
      if (Number(songId) === 20) return simiFor20;
      if (Number(songId) === 30) return simiFor30;
      if (Number(songId) === 10) return simiFor10;
      return [];
    });

    const result = await getPersonalizedRecommendSongs({
      history,
      playCounts,
      batchIndex: 0,
      deps: {
        getSimiSongs,
        getDailyRecommendSongs: vi.fn().mockResolvedValue([]),
      },
    });

    expect(result.personalized).toBe(true);
    expect(result.usedSeedCount).toBe(3);
    // 20 与 30 两首高权重常听曲目都指向了「如果呢」，共现加分应使其排在最前面
    expect(result.tracks[0].id).toBe("200");
    // 不应推回已经是种子或最近刚听过的歌
    expect(result.tracks.map((t) => t.id)).not.toContain("20");
    expect(result.tracks.map((t) => t.id)).not.toContain("30");
  });

  it("支持非网易音源（如 kuwo）常听种子经 searchNeteaseId 解析后拉取 simiSong", async () => {
    const kuwoTrack = makeTrack("kw_888", "十年", "陈奕迅", "kuwo");
    const searchNeteaseId = vi.fn().mockResolvedValue(65538);
    const getSimiSongs = vi
      .fn()
      .mockResolvedValue([
        makeTrack("701", "富士山下", "陈奕迅"),
        makeTrack("702", "红玫瑰", "陈奕迅"),
      ]);

    const res = await getPersonalizedRecommendSongs({
      history: [kuwoTrack],
      playCounts: { kw_888: 8 },
      favorites: [],
      batchIndex: 0,
      deps: {
        searchNeteaseId,
        getSimiSongs,
        getDailyRecommendSongs: vi.fn().mockResolvedValue([]),
      },
    });

    expect(searchNeteaseId).toHaveBeenCalledTimes(1);
    expect(getSimiSongs).toHaveBeenCalledWith(65538, "");
    expect(res.tracks.map((t) => t.name)).toEqual(["富士山下", "红玫瑰"]);
  });

  it("已登录网易云账号时融合 playRecord 听歌排行与 favorites，且换一批轮换种子并避开已推过曲目", async () => {
    const favorites = Array.from({ length: 8 }, (_, idx) =>
      makeTrack(String(1000 + idx), `喜欢歌${idx}`, `歌手${idx}`)
    );
    const getPlayRecord = vi.fn().mockResolvedValue([
      {
        track: makeTrack("5001", "网易周榜常听", "歌手W"),
        playCount: 30,
        score: 100,
      },
    ]);
    const calledSeedIds: number[] = [];
    const getSimiSongs = vi.fn(async (songId: string | number) => {
      const id = Number(songId);
      calledSeedIds.push(id);
      return [
        makeTrack(String(id * 10 + 1), `相似${id}-1`, `推荐歌手${id}A`),
        makeTrack(String(id * 10 + 2), `相似${id}-2`, `推荐歌手${id}B`),
      ];
    });
    const getPersonalFmSongs = vi
      .fn()
      .mockResolvedValue([makeTrack("8888", "私人FM推荐", "FM歌手")]);

    const batch0 = await getPersonalizedRecommendSongs({
      userId: 12345,
      favorites,
      batchIndex: 0,
      deps: {
        getPlayRecord,
        getSimiSongs,
        getPersonalFmSongs,
        getDailyRecommendSongs: vi.fn().mockResolvedValue([]),
      },
    });

    expect(getPlayRecord).toHaveBeenCalledWith(12345, 1, "");
    expect(batch0.personalized).toBe(true);
    const shownKeys = new Set(batch0.tracks.map(getTrackIdentityKey));

    calledSeedIds.length = 0;
    const batch1 = await getPersonalizedRecommendSongs({
      userId: 12345,
      favorites,
      batchIndex: 1,
      excludeKeys: shownKeys,
      previousCandidates: batch0.tracks,
      deps: {
        getPlayRecord,
        getSimiSongs,
        getPersonalFmSongs,
        getDailyRecommendSongs: vi.fn().mockResolvedValue([]),
        getShuffledRecommendSongs: vi.fn().mockResolvedValue([]),
      },
    });

    // 换一批应避开第一批已经展示过的曲目，且纳入了私人 FM
    const batch1Ids = batch1.tracks.map((t) => t.id);
    expect(batch1Ids).toContain("8888");
    for (const key of shownKeys) {
      expect(batch1.tracks.map(getTrackIdentityKey)).not.toContain(key);
    }
  });
});
