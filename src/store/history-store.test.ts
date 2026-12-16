import { describe, it, expect, beforeEach, vi } from "vitest";
import { useHistoryStore } from "./history-store";
import type { MusicTrack } from "@/types/music";

// Mock dependencies
vi.mock("@/lib/storage-adapter", () => ({
  idbStorage: {
    getItem: vi.fn(),
    setItem: vi.fn(),
    removeItem: vi.fn(),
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

describe("HistoryStore", () => {
  beforeEach(() => {
    // Reset store state
    useHistoryStore.setState({
      history: [],
      playCounts: {},
    });
    vi.clearAllMocks();
  });

  describe("addToHistory", () => {
    it("should add a track to history", () => {
      const track = createTrack("1", "Song 1");
      useHistoryStore.getState().addToHistory(track);

      const history = useHistoryStore.getState().history;
      expect(history).toHaveLength(1);
      expect(history[0].id).toBe("1");
    });

    it("should move existing track to top", () => {
      const track1 = createTrack("1", "Song 1");
      const track2 = createTrack("2", "Song 2");

      useHistoryStore.getState().addToHistory(track1);
      useHistoryStore.getState().addToHistory(track2);
      useHistoryStore.getState().addToHistory(track1); // Re-add track1

      const history = useHistoryStore.getState().history;
      expect(history).toHaveLength(2);
      expect(history[0].id).toBe("1"); // Track 1 is now first
      expect(history[1].id).toBe("2");
    });

    it("should limit history size to 100", () => {
      // Add 101 tracks
      for (let i = 0; i < 101; i++) {
        useHistoryStore
          .getState()
          .addToHistory(createTrack(`track-${i}`, `Song ${i}`));
      }

      const history = useHistoryStore.getState().history;
      expect(history).toHaveLength(100);
      expect(history[0].id).toBe("track-100"); // Latest
      expect(history[99].id).toBe("track-1"); // Oldest (track-0 was removed)
    });
  });

  describe("reorderHistory", () => {
    it("整表替换播放历史顺序", () => {
      const a = createTrack("a", "A");
      const b = createTrack("b", "B");
      const c = createTrack("c", "C");
      useHistoryStore.setState({ history: [a, b, c] });

      useHistoryStore.getState().reorderHistory([c, a, b]);

      expect(useHistoryStore.getState().history.map((t) => t.id)).toEqual([
        "c",
        "a",
        "b",
      ]);
    });
  });

  describe("removeFromHistory", () => {
    it("should remove track from history", () => {
      const track = createTrack("1", "Song 1");
      useHistoryStore.getState().addToHistory(track);
      useHistoryStore.getState().removeFromHistory("1");

      expect(useHistoryStore.getState().history).toHaveLength(0);
    });
  });

  describe("clearHistory", () => {
    it("should clear all history", () => {
      useHistoryStore.getState().addToHistory(createTrack("1", "Song 1"));
      useHistoryStore.getState().addToHistory(createTrack("2", "Song 2"));
      useHistoryStore.getState().clearHistory();

      expect(useHistoryStore.getState().history).toHaveLength(0);
      expect(useHistoryStore.getState().playCounts).toEqual({});
    });
  });

  describe("playCounts", () => {
    it("重复播放同一首歌会累加播放次数，删除与换源同步维护频次", () => {
      const t1 = createTrack("1", "Song 1");
      const t2 = createTrack("2", "Song 2");
      useHistoryStore.getState().addToHistory(t1);
      useHistoryStore.getState().addToHistory(t2);
      useHistoryStore.getState().addToHistory(t1);
      useHistoryStore.getState().addToHistory(t1);

      expect(useHistoryStore.getState().playCounts).toEqual({ "1": 3, "2": 1 });

      // 换源后继承原播放次数
      const swapped = {
        ...createTrack("qq_1", "Song 1"),
        source: "qq" as const,
      };
      useHistoryStore.getState().updateTrackInHistory("1", "netease", swapped);
      expect(useHistoryStore.getState().playCounts["qq_1"]).toBe(3);

      useHistoryStore.getState().removeFromHistory("2");
      expect(useHistoryStore.getState().playCounts["2"]).toBeUndefined();
    });
  });
});
