import { create } from "zustand";
import { persist, createJSONStorage } from "zustand/middleware";
import { storeKey } from "./store-keys";
import { idbStorage } from "@/lib/storage-adapter";
import type { MusicTrack } from "@/types/music";
import { cleanTrack } from "@/lib/utils/music";

const MAX_HISTORY = 100;
const MAX_PLAY_COUNTS = 300;

interface HistoryState {
  history: MusicTrack[];
  /** 记录每首歌累计播放次数（key 为 track.id），用于个性化推荐加权 */
  playCounts: Record<string, number>;
  addToHistory: (track: MusicTrack) => void;
  /** 换源后同步历史里的同一条（id + 原 source 双条件，避免跨源同 id 撞车） */
  updateTrackInHistory: (
    trackId: string,
    oldSource: string,
    newTrack: MusicTrack
  ) => void;
  removeFromHistory: (trackId: string) => void;
  /** 批量删除：和歌单页的 removeBatchFromPlaylist 对齐 */
  removeBatchFromHistory: (trackIds: string[]) => void;
  /** 多选拖拽排序：整表替换（调用方传 arrayMove 后的顺序） */
  reorderHistory: (newOrder: MusicTrack[]) => void;
  clearHistory: () => void;
}

function trimPlayCounts(
  counts: Record<string, number>,
  history: MusicTrack[]
): Record<string, number> {
  const keys = Object.keys(counts);
  if (keys.length <= MAX_PLAY_COUNTS) return counts;
  const keepSet = new Set(history.map((t) => t.id));
  const sorted = keys
    .filter((k) => !keepSet.has(k))
    .sort((a, b) => (counts[b] || 0) - (counts[a] || 0))
    .slice(0, Math.max(0, MAX_PLAY_COUNTS - keepSet.size));
  const next: Record<string, number> = {};
  for (const id of keepSet) {
    if (counts[id] > 0) next[id] = counts[id];
  }
  for (const id of sorted) {
    if (counts[id] > 0) next[id] = counts[id];
  }
  return next;
}

export const useHistoryStore = create<HistoryState>()(
  persist(
    (set) => ({
      history: [],
      playCounts: {},

      addToHistory: (track) =>
        set((state) => {
          const filtered = state.history.filter((t) => t.id !== track.id);
          const newHistory = [track, ...filtered].slice(0, MAX_HISTORY);
          const nextCounts = {
            ...state.playCounts,
            [track.id]: (state.playCounts[track.id] || 0) + 1,
          };
          return {
            history: newHistory,
            playCounts: trimPlayCounts(nextCounts, newHistory),
          };
        }),

      updateTrackInHistory: (trackId, oldSource, newTrack) =>
        set((state) => {
          const nextCounts = { ...state.playCounts };
          if (newTrack.id !== trackId && nextCounts[trackId] !== undefined) {
            nextCounts[newTrack.id] = Math.max(
              nextCounts[newTrack.id] || 0,
              nextCounts[trackId]
            );
          }
          return {
            history: state.history.map((t) =>
              t.id === trackId && t.source === oldSource ? newTrack : t
            ),
            playCounts: nextCounts,
          };
        }),

      removeFromHistory: (trackId) =>
        set((state) => {
          const { [trackId]: _, ...restCounts } = state.playCounts;
          return {
            history: state.history.filter((t) => t.id !== trackId),
            playCounts: restCounts,
          };
        }),

      removeBatchFromHistory: (trackIds) =>
        set((state) => {
          const ids = new Set(trackIds);
          const nextCounts: Record<string, number> = {};
          for (const [id, count] of Object.entries(state.playCounts)) {
            if (!ids.has(id)) nextCounts[id] = count;
          }
          return {
            history: state.history.filter((t) => !ids.has(t.id)),
            playCounts: nextCounts,
          };
        }),

      reorderHistory: (newOrder) => set({ history: newOrder }),

      clearHistory: () => set({ history: [], playCounts: {} }),
    }),
    {
      name: storeKey.HistoryStore,
      storage: createJSONStorage(() => idbStorage),
      partialize: (state) => ({
        history: state.history.map(cleanTrack),
        playCounts: state.playCounts,
      }),
    }
  )
);
