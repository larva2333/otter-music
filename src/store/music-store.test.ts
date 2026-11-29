import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { dedupeSourceConfigs, useMusicStore } from "./music-store";
import { storeKey } from "./store-keys";
import { idbStorage } from "@/lib/storage-adapter";
import type { MusicTrack } from "@/types/music";

// Mock dependencies
vi.mock("@/lib/storage-adapter", () => ({
  idbStorage: {
    getItem: vi.fn(),
    setItem: vi.fn(),
    removeItem: vi.fn(),
  },
}));

vi.mock("@/lib/utils/toast", () => ({
  toastUtils: {
    info: vi.fn(),
    success: vi.fn(),
    error: vi.fn(),
  },
}));

// Helper to create a dummy track
const createTrack = (id: string, title: string): MusicTrack => ({
  id,
  name: title,
  artist: ["Artist"],
  album: "Album",
  pic_id: id,
  url_id: id,
  lyric_id: id,
  source: "netease",
});

describe("MusicStore", () => {
  beforeEach(() => {
    // Reset store state
    useMusicStore.setState({
      favorites: [],
      playlists: [],
      queue: [],
      originalQueue: [],
      currentIndex: 0,
      isShuffle: false,
      isPlaying: false,
      currentAudioTime: 0,
      fullScreenBackgroundMode: "theme",
    });
    vi.clearAllMocks();
  });

  describe("Settings", () => {
    it("老数据里重复的酷我只保留一条，且优先留启用的那条", () => {
      const deduped = dedupeSourceConfigs([
        { source: "kuwo", enabled: false, visible: false },
        { source: "higequ", enabled: true, visible: true },
        { source: "kuwo", enabled: true, visible: true },
      ]);

      expect(deduped.map((c) => c.source)).toEqual(["kuwo", "higequ"]);
      expect(deduped[0].enabled && deduped[0].visible).toBe(true);
    });

    it("should use theme color background by default", () => {
      expect(useMusicStore.getState().fullScreenBackgroundMode).toBe("theme");
    });

    it("should update full screen background mode", () => {
      useMusicStore.getState().setFullScreenBackgroundMode("cover");
      expect(useMusicStore.getState().fullScreenBackgroundMode).toBe("cover");

      useMusicStore.getState().setFullScreenBackgroundMode("texture");
      expect(useMusicStore.getState().fullScreenBackgroundMode).toBe("texture");

      useMusicStore.getState().setFullScreenBackgroundMode("photo");
      expect(useMusicStore.getState().fullScreenBackgroundMode).toBe("photo");
    });

    it("自定义背景图与黑胶颜色可写入并重置", () => {
      expect(useMusicStore.getState().customBackgroundImage).toBeNull();
      expect(useMusicStore.getState().vinylColor).toBe("#0A0A0A");

      useMusicStore
        .getState()
        .setCustomBackgroundImage("data:image/jpeg;base64,AA");
      useMusicStore.getState().setVinylColor("transparent");
      expect(useMusicStore.getState().customBackgroundImage).toContain(
        "data:image"
      );
      expect(useMusicStore.getState().vinylColor).toBe("transparent");

      useMusicStore.getState().setCustomBackgroundImage(null);
      useMusicStore.getState().setVinylColor("#0A0A0A");
      expect(useMusicStore.getState().customBackgroundImage).toBeNull();
      expect(useMusicStore.getState().vinylColor).toBe("#0A0A0A");
    });

    it("播放条背景 / 浅色背景开关默认开启且可切换", () => {
      expect(useMusicStore.getState().showBarBackground).toBe(true);
      expect(useMusicStore.getState().lightThemeLightBackground).toBe(true);

      useMusicStore.getState().setShowBarBackground(false);
      useMusicStore.getState().setLightThemeLightBackground(false);
      expect(useMusicStore.getState().showBarBackground).toBe(false);
      expect(useMusicStore.getState().lightThemeLightBackground).toBe(false);
    });
  });

  describe("Playback seek", () => {
    it("拖动落针时同步更新 currentAudioTime，避免小球先退回旧位置再跳回来", () => {
      useMusicStore.setState({ currentAudioTime: 12, duration: 200 });

      useMusicStore.getState().seek(90);

      const state = useMusicStore.getState();
      expect(state.currentAudioTime).toBe(90);
      expect(state.seekTargetTime).toBe(90);
      expect(state.seekTimestamp).toBeGreaterThan(0);
      expect(state.isPlaying).toBe(true);
      expect(state.hasUserGesture).toBe(true);
    });
  });

  describe("reorderQueue", () => {
    it("拖拽重排后 currentIndex 跟随当前曲目移到新位置", () => {
      const a = createTrack("a", "A");
      const b = createTrack("b", "B");
      const c = createTrack("c", "C");
      useMusicStore.setState({ queue: [a, b, c], currentIndex: 1, isShuffle: false });

      // b 从中间拖到末尾
      useMusicStore.getState().reorderQueue([a, c, b]);

      const state = useMusicStore.getState();
      expect(state.queue.map((t) => t.id)).toEqual(["a", "c", "b"]);
      expect(state.currentIndex).toBe(2);
      expect(state.queue[state.currentIndex].id).toBe("b");
      expect(state.originalQueue.map((t) => t.id)).toEqual(["a", "c", "b"]);
    });
  });

  describe("Favorites", () => {
    it("should add a track to favorites", () => {
      const track = createTrack("1", "Song 1");
      const result = useMusicStore.getState().addToFavorites(track);

      expect(result).toBeNull();
      expect(useMusicStore.getState().favorites).toHaveLength(1);
      expect(useMusicStore.getState().favorites[0].id).toBe("1");
    });

    it("should not add duplicate track to favorites", () => {
      const track = createTrack("1", "Song 1");
      useMusicStore.getState().addToFavorites(track);
      const result = useMusicStore.getState().addToFavorites(track);

      expect(result).toBe("已在「我的喜欢」中");
      expect(useMusicStore.getState().favorites).toHaveLength(1);
    });

    it("should allow adding local tracks to favorites", () => {
      const track = {
        ...createTrack("local1", "Local Song"),
        source: "local" as const,
      };
      const result = useMusicStore.getState().addToFavorites(track);

      expect(result).toBeNull();
      expect(useMusicStore.getState().favorites).toHaveLength(1);
      expect(useMusicStore.getState().isFavorite("local1")).toBe(true);
    });

    it("should remove and restore favorites", () => {
      const track = createTrack("1", "Song 1");
      useMusicStore.getState().addToFavorites(track);

      useMusicStore.getState().removeFromFavorites("1");
      expect(useMusicStore.getState().favorites[0].is_deleted).toBe(true);
      expect(useMusicStore.getState().isFavorite("1")).toBe(false);

      useMusicStore.getState().restoreFromFavorites("1");
      expect(useMusicStore.getState().favorites[0].is_deleted).toBe(false);
      expect(useMusicStore.getState().isFavorite("1")).toBe(true);
    });
  });

  describe("addBatchToFavorites", () => {
    it("should add multiple tracks in a single set call", () => {
      const tracks = [
        createTrack("1", "Song 1"),
        createTrack("2", "Song 2"),
        createTrack("3", "Song 3"),
      ];
      useMusicStore.getState().addBatchToFavorites(tracks);

      const favorites = useMusicStore.getState().favorites;
      expect(favorites).toHaveLength(3);
      expect(favorites.map((t) => t.id)).toEqual(
        expect.arrayContaining(["1", "2", "3"])
      );
    });

    it("should allow adding local tracks in batch", () => {
      const tracks = [
        createTrack("1", "Song 1"),
        { ...createTrack("local1", "Local Song"), source: "local" as const },
      ];
      useMusicStore.getState().addBatchToFavorites(tracks);

      const favorites = useMusicStore.getState().favorites;
      expect(favorites).toHaveLength(2);
      expect(favorites.map((t) => t.id)).toEqual(
        expect.arrayContaining(["1", "local1"])
      );
    });

    it("should not add duplicates already in favorites", () => {
      useMusicStore.getState().addToFavorites(createTrack("1", "Song 1"));
      useMusicStore
        .getState()
        .addBatchToFavorites([
          createTrack("1", "Song 1"),
          createTrack("2", "Song 2"),
        ]);

      const favorites = useMusicStore.getState().favorites;
      const ids = favorites.filter((t) => !t.is_deleted).map((t) => t.id);
      expect(ids.filter((id) => id === "1")).toHaveLength(1);
      expect(ids).toContain("2");
    });

    it("should re-add tracks that were soft-deleted (restore semantics)", () => {
      useMusicStore.getState().addToFavorites(createTrack("1", "Song 1"));
      useMusicStore.getState().removeFromFavorites("1");
      expect(useMusicStore.getState().isFavorite("1")).toBe(false);

      useMusicStore
        .getState()
        .addBatchToFavorites([createTrack("1", "Song 1")]);
      expect(useMusicStore.getState().isFavorite("1")).toBe(true);
    });

    it("should add batch when all tracks are local", () => {
      useMusicStore
        .getState()
        .addBatchToFavorites([
          { ...createTrack("l1", "L1"), source: "local" as const },
        ]);
      expect(useMusicStore.getState().favorites).toHaveLength(1);
      expect(useMusicStore.getState().favorites[0].id).toBe("l1");
    });

    it("should preserve deleted favorites when replacing active favorites", () => {
      useMusicStore.getState().addToFavorites(createTrack("1", "Song 1"));
      useMusicStore.getState().addToFavorites(createTrack("2", "Song 2"));
      useMusicStore.getState().removeFromFavorites("1");

      useMusicStore
        .getState()
        .replaceActiveFavorites([createTrack("2", "Song 2 updated")]);

      const favorites = useMusicStore.getState().favorites;
      expect(favorites).toHaveLength(2);
      expect(favorites[0]).toMatchObject({
        id: "2",
        name: "Song 2 updated",
        is_deleted: false,
      });
      expect(favorites[1]).toMatchObject({ id: "1", is_deleted: true });
    });
  });

  describe("addBatchToPlaylist", () => {
    it("should add multiple tracks to a playlist in one set call", () => {
      const pid = useMusicStore.getState().createPlaylist("Test");
      const tracks = [createTrack("1", "Song 1"), createTrack("2", "Song 2")];
      useMusicStore.getState().addBatchToPlaylist(pid, tracks);

      const playlist = useMusicStore
        .getState()
        .playlists.find((p) => p.id === pid);
      expect(playlist?.tracks).toHaveLength(2);
    });

    it("should allow adding local tracks individually and in batch", () => {
      const pid = useMusicStore.getState().createPlaylist("Test");
      useMusicStore.getState().addToPlaylist(pid, {
        ...createTrack("l0", "Local 0"),
        source: "local" as const,
      });
      useMusicStore
        .getState()
        .addBatchToPlaylist(pid, [
          createTrack("1", "Song 1"),
          { ...createTrack("l1", "Local 1"), source: "local" as const },
        ]);

      const playlist = useMusicStore
        .getState()
        .playlists.find((p) => p.id === pid);
      const ids = playlist?.tracks.map((t) => t.id) ?? [];
      expect(ids).toContain("l0");
      expect(ids).toContain("l1");
      expect(ids).toContain("1");
      expect(playlist?.tracks).toHaveLength(3);
    });

    it("should not create duplicates in playlist", () => {
      const pid = useMusicStore.getState().createPlaylist("Test");
      useMusicStore.getState().addToPlaylist(pid, createTrack("1", "Song 1"));
      useMusicStore
        .getState()
        .addBatchToPlaylist(pid, [
          createTrack("1", "Song 1"),
          createTrack("2", "Song 2"),
        ]);

      const playlist = useMusicStore
        .getState()
        .playlists.find((p) => p.id === pid);
      const ids =
        playlist?.tracks.filter((t) => !t.is_deleted).map((t) => t.id) ?? [];
      expect(ids.filter((id) => id === "1")).toHaveLength(1);
      expect(ids).toContain("2");
    });
  });

  describe("addBatchToNextPlay", () => {
    it("should insert all tracks after current in an empty queue", () => {
      const tracks = [createTrack("1", "Song 1"), createTrack("2", "Song 2")];
      useMusicStore.getState().addBatchToNextPlay(tracks);

      const state = useMusicStore.getState();
      expect(state.queue).toHaveLength(2);
      expect(state.queue[0].id).toBe("1");
    });

    it("should insert tracks after current index when queue exists", () => {
      const initialTracks = [createTrack("A", "A"), createTrack("B", "B")];
      useMusicStore.setState({
        queue: initialTracks,
        originalQueue: initialTracks,
        currentIndex: 0,
      });

      useMusicStore
        .getState()
        .addBatchToNextPlay([createTrack("X", "X"), createTrack("Y", "Y")]);

      const { queue } = useMusicStore.getState();
      expect(queue[0].id).toBe("A");
      expect(queue[1].id).toBe("X");
      expect(queue[2].id).toBe("Y");
      expect(queue[3].id).toBe("B");
    });

    it("should handle shuffle mode: also update originalQueue", () => {
      const initialTracks = [createTrack("A", "A"), createTrack("B", "B")];
      useMusicStore.setState({
        queue: initialTracks,
        originalQueue: initialTracks,
        currentIndex: 0,
        isShuffle: true,
      });

      useMusicStore.getState().addBatchToNextPlay([createTrack("X", "X")]);

      const { queue, originalQueue } = useMusicStore.getState();
      expect(queue[1].id).toBe("X");
      // originalQueue should also contain the new track
      expect(originalQueue.some((t) => t.id === "X")).toBe(true);
    });
  });

  describe("Playlists", () => {
    it("should create a playlist", () => {
      const id = useMusicStore.getState().createPlaylist("My Playlist");
      expect(id).toBeDefined();

      const playlists = useMusicStore.getState().playlists;
      expect(playlists).toHaveLength(1);
      expect(playlists[0].name).toBe("My Playlist");
      expect(playlists[0].id).toBe(id);
    });

    it("should delete and restore playlist", () => {
      const id = useMusicStore.getState().createPlaylist("My Playlist");

      useMusicStore.getState().deletePlaylist(id);
      expect(useMusicStore.getState().playlists[0].is_deleted).toBe(true);

      useMusicStore.getState().restorePlaylist(id);
      expect(useMusicStore.getState().playlists[0].is_deleted).toBe(false);
    });

    it("should add track to playlist", () => {
      const pid = useMusicStore.getState().createPlaylist("My Playlist");
      const track = createTrack("1", "Song 1");

      useMusicStore.getState().addToPlaylist(pid, track);

      const playlist = useMusicStore
        .getState()
        .playlists.find((p) => p.id === pid);
      expect(playlist?.tracks).toHaveLength(1);
      expect(playlist?.tracks[0].id).toBe("1");
    });

    it("should preserve deleted playlist tracks when replacing active tracks", () => {
      const pid = useMusicStore.getState().createPlaylist("My Playlist");
      useMusicStore.getState().addToPlaylist(pid, createTrack("1", "Song 1"));
      useMusicStore.getState().addToPlaylist(pid, createTrack("2", "Song 2"));
      useMusicStore.getState().removeFromPlaylist(pid, "1");

      useMusicStore
        .getState()
        .replaceActivePlaylistTracks(pid, [createTrack("2", "Song 2 updated")]);

      const playlist = useMusicStore
        .getState()
        .playlists.find((p) => p.id === pid);
      expect(playlist?.tracks).toHaveLength(2);
      expect(playlist?.tracks[0]).toMatchObject({
        id: "2",
        name: "Song 2 updated",
        is_deleted: false,
      });
      expect(playlist?.tracks[1]).toMatchObject({ id: "1", is_deleted: true });
    });
  });

  describe("Queue Management", () => {
    const tracks = [
      createTrack("1", "Song 1"),
      createTrack("2", "Song 2"),
      createTrack("3", "Song 3"),
    ];

    it("playContext should set queue correctly in normal mode", () => {
      useMusicStore.getState().playContext(tracks, 1); // Play starting from index 1 (Song 2)

      const state = useMusicStore.getState();
      expect(state.queue).toHaveLength(3);
      expect(state.currentIndex).toBe(1);
      expect(state.queue[1].id).toBe("2");
      expect(state.isShuffle).toBe(false);
    });

    it("playContext should set queue correctly in shuffle mode", () => {
      useMusicStore.setState({ isShuffle: true });
      useMusicStore.getState().playContext(tracks, 1); // Play Song 2

      const state = useMusicStore.getState();
      expect(state.queue).toHaveLength(3);
      expect(state.queue[0].id).toBe("2"); // Current played song is always first in shuffled queue (impl detail) or handled by currentIndex=0
      expect(state.currentIndex).toBe(0);
      expect(state.originalQueue).toHaveLength(3);
    });

    it("toggleShuffle should shuffle queue but keep current track playing", () => {
      // Setup: [1, 2, 3], playing 2 (index 1)
      useMusicStore.setState({
        queue: tracks,
        originalQueue: tracks,
        currentIndex: 1,
        isShuffle: false,
      });

      useMusicStore.getState().toggleShuffle();

      const state = useMusicStore.getState();
      expect(state.isShuffle).toBe(true);
      expect(state.queue[0].id).toBe("2"); // Current track moved to top
      expect(state.currentIndex).toBe(0);
      expect(state.queue).toHaveLength(3);
      // Original queue should be preserved
      expect(state.originalQueue).toEqual(tracks);
    });

    it("toggleShuffle off should restore original queue order", () => {
      // Setup: Shuffle mode, queue might be [2, 1, 3] (shuffled), playing 2
      useMusicStore.setState({
        isShuffle: true,
        queue: [tracks[1], tracks[0], tracks[2]],
        originalQueue: tracks,
        currentIndex: 0, // Playing tracks[1] (Song 2)
      });

      useMusicStore.getState().toggleShuffle();

      const state = useMusicStore.getState();
      expect(state.isShuffle).toBe(false);
      expect(state.queue).toEqual(tracks); // Back to original order
      expect(state.currentIndex).toBe(1); // Still pointing to Song 2
    });

    it("addToNextPlay should insert track after current index", () => {
      // Setup: [1, 2], playing 1 (index 0)
      const initialQueue = [tracks[0], tracks[1]];
      useMusicStore.setState({
        queue: initialQueue,
        originalQueue: initialQueue,
        currentIndex: 0,
      });

      const newTrack = createTrack("3", "Song 3");
      useMusicStore.getState().addToNextPlay(newTrack);

      const state = useMusicStore.getState();
      expect(state.queue).toHaveLength(3);
      expect(state.queue[1].id).toBe("3"); // Inserted at index 1
      expect(state.queue[2].id).toBe("2"); // Previous next song pushed down
    });

    it("should remove track from queue and adjust index", () => {
      // Setup: [1, 2, 3], playing 2 (index 1)
      useMusicStore.setState({
        queue: tracks,
        originalQueue: tracks,
        currentIndex: 1,
        isPlaying: true,
      });

      // Remove current song (Song 2)
      useMusicStore.getState().removeFromQueue("2");

      const state = useMusicStore.getState();
      expect(state.queue).toHaveLength(2);
      expect(state.queue[0].id).toBe("1");
      expect(state.queue[1].id).toBe("3");
      // Should point to next song (Song 3 which is now at index 1) or stay at index 1?
      // Logic: if removing current, index stays same (pointing to next) unless it was last
      // Here: removed index 1. Array shifts. Old index 2 becomes 1. So index 1 is now Song 3.
      expect(state.currentIndex).toBe(1);
      expect(state.queue[state.currentIndex].id).toBe("3");

      // Remove previous song (Song 1)
      useMusicStore.getState().removeFromQueue("1");
      const state2 = useMusicStore.getState();
      expect(state2.queue).toHaveLength(1);
      // Index should decrease
      expect(state2.currentIndex).toBe(0);
      expect(state2.queue[0].id).toBe("3");
    });
  });

  describe("Persistence (partialize)", () => {
    afterEach(() => {
      vi.mocked(idbStorage.getItem).mockReset();
    });

    it("should persist originalQueue so shuffled order survives restart", () => {
      const tracks = [createTrack("1", "Song 1"), createTrack("2", "Song 2")];
      useMusicStore.setState({
        queue: [tracks[1], tracks[0]],
        originalQueue: tracks,
        currentIndex: 0,
        isShuffle: true,
      });

      const call = vi
        .mocked(idbStorage.setItem)
        .mock.calls.find(([name]) => name === storeKey.MusicStore);
      expect(call).toBeDefined();

      const persisted = JSON.parse(call![1]);
      expect(persisted.state.isShuffle).toBe(true);
      expect(
        persisted.state.originalQueue.map((t: MusicTrack) => t.id)
      ).toEqual(["1", "2"]);
    });

    it("should restore originalQueue on rehydrate and un-shuffle back to original order", async () => {
      const tracks = [createTrack("1", "Song 1"), createTrack("2", "Song 2")];
      vi.mocked(idbStorage.getItem).mockResolvedValue(
        JSON.stringify({
          state: {
            queue: [tracks[1], tracks[0]],
            originalQueue: tracks,
            currentIndex: 0,
            isShuffle: true,
          },
          version: 0,
        })
      );

      await useMusicStore.persist.rehydrate();
      expect(useMusicStore.getState().originalQueue.map((t) => t.id)).toEqual([
        "1",
        "2",
      ]);

      // 回归 originalQueue 未持久化的 bug：重启后关闭随机应恢复原队列顺序
      useMusicStore.getState().toggleShuffle();
      expect(useMusicStore.getState().queue.map((t) => t.id)).toEqual([
        "1",
        "2",
      ]);
    });
  });
});

describe("浏览位置不跨进程记忆", () => {
  afterEach(() => {
    vi.mocked(idbStorage.getItem).mockReset();
  });

  it("hydration 忽略存档里的分类，冷启动回到「全部」", async () => {
    vi.mocked(idbStorage.getItem).mockResolvedValue(
      JSON.stringify({
        state: {
          lastPlaylistCategory: "说唱",
          lastBillboardGroup: "albums",
        },
        version: 0,
      })
    );

    await useMusicStore.persist.rehydrate();

    const state = useMusicStore.getState();
    // 分类改成 id 之后默认是推荐分类的 id（recommend），不再是旧的中文名「全部」
    expect(state.lastPlaylistCategory).toBe("recommend");
    expect(state.lastBillboardGroup).toBe("songs");
  });

  it("resetBrowsePosition 把浏览位置归零", () => {
    useMusicStore.setState({
      lastPlaylistCategory: "说唱",
      lastBillboardGroup: "albums",
    });

    useMusicStore.getState().resetBrowsePosition();

    const state = useMusicStore.getState();
    expect(state.lastPlaylistCategory).toBe("recommend");
    expect(state.lastBillboardGroup).toBe("songs");
  });

  it("不再把浏览位置写进持久化存档", () => {
    useMusicStore.setState({ lastPlaylistCategory: "说唱" });

    const writes = vi
      .mocked(idbStorage.setItem)
      .mock.calls.filter(([name]) => name === storeKey.MusicStore);
    const persisted = JSON.parse(writes[writes.length - 1][1]);

    expect(persisted.state.lastPlaylistCategory).toBeUndefined();
    expect(persisted.state.lastBillboardGroup).toBeUndefined();
  });
});
