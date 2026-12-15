import type { StateCreator } from "zustand";
import type { MusicState } from "./types";
import type { MusicTrack } from "@/types/music";
import { clamp, shuffleArray } from "./shared";

// --- Queue Helper ---
function insertNext(
  state: MusicState,
  track: MusicTrack,
  playImmediately: boolean
): Partial<MusicState> {
  if (!state.queue.length)
    return {
      queue: [track],
      originalQueue: state.isShuffle ? [track] : [],
      currentIndex: 0,
      ...(playImmediately && { currentAudioTime: 0 }),
    };

  const q = [...state.queue];
  const existIdx = q.findIndex((t) => t.id === track.id);
  if (existIdx === state.currentIndex)
    return playImmediately ? { currentAudioTime: 0 } : {};

  let targetIdx = state.currentIndex + 1;
  let curIdx = state.currentIndex;

  if (existIdx !== -1) {
    q.splice(existIdx, 1);
    if (existIdx < state.currentIndex) {
      targetIdx--;
      curIdx--;
    }
  }
  q.splice(targetIdx, 0, track);

  let oq = state.originalQueue;
  if (state.isShuffle) {
    oq = [...(state.originalQueue || [])];
    const curId = state.queue[state.currentIndex]?.id;
    const oqExistIdx = oq.findIndex((t) => t.id === track.id);
    if (oqExistIdx !== -1) oq.splice(oqExistIdx, 1);
    const oqCurIdx = curId ? oq.findIndex((t) => t.id === curId) : -1;
    oq.splice(oqCurIdx !== -1 ? oqCurIdx + 1 : oq.length, 0, track);
  }

  return {
    queue: q,
    originalQueue: oq,
    currentIndex: playImmediately ? targetIdx : curIdx,
    ...(playImmediately && { currentAudioTime: 0 }),
  };
}

/**
 * 当前这一条音频是怎么来的，用于在播放界面显示「当前用的音源」。
 * 不持久化：冷启动恢复播放时会重新解析并写回。
 */
export type AudioOriginVia =
  | "official"
  | "lx"
  | "higequ"
  | "download"
  | "offline"
  | "local";

export interface AudioOrigin {
  via: AudioOriginVia;
  /** 曲目所属音源 id（qq / _netease / 导入源 id …） */
  source: string;
  /** via === "lx" 时，实际接管播放的洛雪脚本名 */
  lxName?: string;
  /** 记录时间（运行期 map 用，避免旧记录一直沿用） */
  at?: number;
}

/** 曲目唯一键：不同音源可能撞 id，必须带 source */
export function trackOriginKey(
  track: Pick<MusicTrack, "source" | "id">
): string {
  return `${track.source}:${track.id}`;
}

export interface PlaybackSlice {
  volume: number;
  isRepeat: boolean;
  isShuffle: boolean;
  currentAudioTime: number;
  isPlaying: boolean;
  isLoading: boolean;
  seekTimestamp: number;
  seekTargetTime: number;
  duration: number;
  currentAudioUrl: string | null;
  currentAudioOrigin: AudioOrigin | null;
  /**
   * 每首曲目**上一次实际取到链的来源**（运行期，不持久化）。
   *
   * 播放条只能反映「当前这首」，而列表 / 「···」菜单要显示的是
   * 各自那一首的实际供源。换源成功后曲目本身会被替换，
   * 但洛雪脚本接管只换直链、不换曲目 —— 此时只有这份记录
   * 才能让列表和菜单也标出「⚡ 实际供源的脚本」。
   */
  trackOrigins: Record<string, AudioOrigin>;
  hasUserGesture: boolean;
  consecutiveFailures: number;
  maxConsecutiveFailures: number;
  urlRecoveryKey: number;
  incrementUrlRecoveryKey: () => void;
  /** 投放切回本机时直接复用已有直链的恢复请求（运行期字段，不持久化） */
  localResumeKey: number;
  localResumeUrl: string | null;
  /** 接管直链后是否立即起播（投放中暂停时切回本机只对齐进度、不自动出声） */
  localResumeAutoplay: boolean;
  requestLocalPlayback: (url: string, autoplay?: boolean) => void;
  clearLocalResumeUrl: () => void;
  setVolume: (volume: number) => void;
  toggleRepeat: () => void;
  toggleShuffle: () => void;
  setAudioCurrentTime: (time: number) => void;
  setDuration: (duration: number) => void;
  setIsPlaying: (isPlaying: boolean) => void;
  togglePlay: () => void;
  setIsLoading: (isLoading: boolean) => void;
  seek: (time: number) => void;
  clearSeekTargetTime: () => void;
  setCurrentAudioUrl: (url: string | null) => void;
  setCurrentAudioOrigin: (origin: AudioOrigin | null) => void;
  /** 记录某首曲目实际用的供源（列表 / 菜单据此同步显示） */
  recordTrackOrigin: (track: MusicTrack, origin: AudioOrigin | null) => void;
  setUserGesture: () => void;
  incrementFailures: () => number;
  resetFailures: () => void;
  coverUrl: string | null;
  setCoverUrl: (url: string | null) => void;

  queue: MusicTrack[];
  originalQueue: MusicTrack[];
  currentIndex: number;
  contextId: string | null;
  playContext: (
    tracks: MusicTrack[],
    startIndex?: number,
    contextId?: string
  ) => void;
  addToNextPlay: (track: MusicTrack) => void;
  playTrackAsNext: (track: MusicTrack) => void;
  addBatchToNextPlay: (tracks: MusicTrack[]) => void;
  skipToNext: () => void;
  skipToPrevious: () => void;
  removeFromQueue: (trackId: string) => void;
  /** 多选拖拽排序：整表替换，currentIndex 跟随当前曲目移到新位置 */
  reorderQueue: (newOrder: MusicTrack[]) => void;
  clearQueue: () => void;
  reshuffle: () => void;
  setCurrentIndex: (index: number, resetTime?: boolean) => void;
  setCurrentIndexAndPlay: (index: number) => void;
  updateTrackInQueue: (trackId: string, newTrack: MusicTrack) => void;
}

export const createPlaybackSlice: StateCreator<
  MusicState,
  [],
  [],
  PlaybackSlice
> = (set, get) => ({
  volume: 1.0,
  isRepeat: false,
  isShuffle: false,
  currentAudioTime: 0,
  isPlaying: false,
  isLoading: false,
  seekTimestamp: 0,
  seekTargetTime: -1,
  duration: 0,
  currentAudioUrl: null,
  currentAudioOrigin: null,
  trackOrigins: {},
  hasUserGesture: false,
  consecutiveFailures: 0,
  maxConsecutiveFailures: 3,
  urlRecoveryKey: 0,
  localResumeKey: 0,
  localResumeUrl: null,
  localResumeAutoplay: true,
  coverUrl: null,
  setVolume: (volume) => set({ volume }),
  toggleRepeat: () => set((s) => ({ isRepeat: !s.isRepeat })),
  setAudioCurrentTime: (currentAudioTime) => set({ currentAudioTime }),
  setDuration: (duration) => set({ duration }),
  setIsPlaying: (isPlaying) => set({ isPlaying }),
  togglePlay: () =>
    set((s) => ({ hasUserGesture: true, isPlaying: !s.isPlaying })),
  setIsLoading: (isLoading) => set({ isLoading }),
  seek: (time) =>
    set({
      // 同步落针：松手瞬间进度条就要停在落点，不能等 useSeekHandler 的 effect
      // 异步写回 currentAudioTime —— 否则中间一帧会退回旧时间再跳回来，
      // 表现为拖动进度条时小球来回跳。
      currentAudioTime: time,
      seekTargetTime: time,
      seekTimestamp: Date.now(),
      isPlaying: true,
      hasUserGesture: true,
    }),
  clearSeekTargetTime: () => set({ seekTargetTime: -1 }),
  setCurrentAudioUrl: (currentAudioUrl) => set({ currentAudioUrl }),
  setCurrentAudioOrigin: (currentAudioOrigin) => set({ currentAudioOrigin }),
  recordTrackOrigin: (track, origin) =>
    set((s) => {
      const key = trackOriginKey(track);
      if (!origin) {
        if (!(key in s.trackOrigins)) return {};
        const next = { ...s.trackOrigins };
        delete next[key];
        return { trackOrigins: next };
      }
      return {
        trackOrigins: {
          ...s.trackOrigins,
          [key]: { ...origin, at: Date.now() },
        },
      };
    }),
  setUserGesture: () => set({ hasUserGesture: true }),
  resetFailures: () => set({ consecutiveFailures: 0 }),
  setCoverUrl: (coverUrl) => set({ coverUrl }),
  incrementUrlRecoveryKey: () =>
    set((s) => ({ urlRecoveryKey: s.urlRecoveryKey + 1 })),
  requestLocalPlayback: (url, autoplay = true) =>
    set((s) => ({
      localResumeUrl: url,
      localResumeAutoplay: autoplay,
      localResumeKey: s.localResumeKey + 1,
    })),
  clearLocalResumeUrl: () =>
    set({ localResumeUrl: null, localResumeAutoplay: true }),
  incrementFailures: () => {
    const f = get().consecutiveFailures + 1;
    set({ consecutiveFailures: f });
    return f;
  },

  // --- Queue Management ---
  queue: [],
  originalQueue: [],
  currentIndex: 0,
  contextId: null,

  toggleShuffle: () =>
    set((s) => {
      const curIdx = clamp(s.currentIndex, Math.max(0, s.queue.length - 1));
      if (!s.isShuffle) {
        if (s.queue.length <= 1)
          return { isShuffle: true, originalQueue: s.queue };
        const curTrack = s.queue[curIdx];
        const rest = s.queue.filter((_, i) => i !== curIdx);
        return {
          isShuffle: true,
          originalQueue: s.queue,
          queue: [curTrack, ...shuffleArray(rest)],
          currentIndex: 0,
        };
      }
      const newIdx = s.originalQueue.findIndex(
        (t) => t.id === s.queue[curIdx]?.id
      );
      return {
        isShuffle: false,
        queue: s.originalQueue.length ? s.originalQueue : s.queue,
        currentIndex: Math.max(0, newIdx),
        originalQueue: [],
      };
    }),

  playContext: (tracks, startIdx = 0, contextId) =>
    set((s) => {
      if (!tracks.length)
        return {
          queue: [],
          originalQueue: [],
          currentIndex: 0,
          currentAudioTime: 0,
          isPlaying: false,
          contextId: null,
        };
      const idx = clamp(startIdx, tracks.length - 1);
      if (s.isShuffle) {
        if (contextId && s.contextId === contextId && startIdx !== undefined) {
          const targetIdx = s.queue.findIndex(
            (t) => t.id === tracks[startIdx].id
          );
          if (targetIdx !== -1)
            return {
              currentIndex: targetIdx,
              currentAudioTime: 0,
              hasUserGesture: true,
            };
        }
        const realIdx =
          startIdx !== undefined
            ? idx
            : Math.floor(Math.random() * tracks.length);
        const rest = shuffleArray(tracks.filter((_, i) => i !== realIdx));
        return {
          queue: [tracks[realIdx], ...rest],
          originalQueue: tracks,
          currentIndex: 0,
          currentAudioTime: 0,
          hasUserGesture: true,
          contextId: contextId ?? null,
        };
      }
      return {
        queue: tracks,
        originalQueue: tracks,
        currentIndex: idx,
        currentAudioTime: 0,
        hasUserGesture: true,
        contextId: contextId ?? null,
      };
    }),

  addBatchToNextPlay: (tracks) =>
    set((s) => {
      if (!tracks.length) return s;
      if (!s.queue.length) {
        return {
          queue: [...tracks],
          originalQueue: s.isShuffle ? [...tracks] : [],
          currentIndex: 0,
        };
      }
      let state = s as MusicState;
      for (const track of [...tracks].reverse()) {
        state = {
          ...state,
          ...insertNext(state, track, false),
        } as MusicState;
      }
      return {
        queue: state.queue,
        originalQueue: state.originalQueue,
        currentIndex: state.currentIndex,
      };
    }),

  addToNextPlay: (track) => set((s) => insertNext(s, track, false)),
  playTrackAsNext: (track) => set((s) => insertNext(s, track, true)),

  removeFromQueue: (tid) =>
    set((s) => {
      const idx = s.queue.findIndex((t) => t.id === tid);
      if (idx === -1) return {};
      const q = s.queue.filter((t) => t.id !== tid);
      if (!q.length)
        return {
          queue: [],
          originalQueue: [],
          currentIndex: 0,
          currentAudioTime: 0,
          isPlaying: false,
        };
      return {
        queue: q,
        originalQueue: s.isShuffle
          ? (s.originalQueue || []).filter((t) => t.id !== tid)
          : s.originalQueue,
        currentIndex:
          idx < s.currentIndex
            ? s.currentIndex - 1
            : Math.min(s.currentIndex, q.length - 1),
      };
    }),

  reorderQueue: (newOrder) =>
    set((s) => {
      // 当前曲目在旧队列里的 id：乱序模式下 queue 本身就是打乱后的顺序，
      // currentIndex 直接指向它；非乱序时 originalQueue 同步保持原顺序。
      const currentTrack = s.queue[s.currentIndex];
      const currentIndex = currentTrack
        ? Math.max(
            0,
            newOrder.findIndex((t) => t.id === currentTrack.id)
          )
        : 0;
      return {
        queue: newOrder,
        originalQueue: s.isShuffle ? s.originalQueue : newOrder,
        currentIndex,
      };
    }),

  clearQueue: () =>
    set({
      queue: [],
      originalQueue: [],
      currentIndex: 0,
      currentAudioTime: 0,
      isPlaying: false,
      duration: 0,
      contextId: null,
    }),
  reshuffle: () =>
    set((s) =>
      s.isShuffle && s.queue.length > 1
        ? {
            queue: [
              s.queue[s.currentIndex],
              ...shuffleArray(
                (s.originalQueue?.length ? s.originalQueue : s.queue).filter(
                  (t) => t.id !== s.queue[s.currentIndex].id
                )
              ),
            ],
            currentIndex: 0,
          }
        : {}
    ),

  setCurrentIndex: (idx, resetTime = true) =>
    set((s) => ({
      currentIndex: s.queue.length ? clamp(idx, s.queue.length - 1) : 0,
      currentAudioTime: resetTime ? 0 : s.currentAudioTime,
    })),
  setCurrentIndexAndPlay: (idx) =>
    set((s) => ({
      currentIndex: s.queue.length ? clamp(idx, s.queue.length - 1) : 0,
      currentAudioTime: 0,
      hasUserGesture: true,
      isPlaying: true,
    })),
  skipToNext: () =>
    set((s) =>
      s.queue.length
        ? {
            currentIndex: (s.currentIndex + 1) % s.queue.length,
            currentAudioTime: 0,
          }
        : {}
    ),
  skipToPrevious: () =>
    set((s) =>
      s.queue.length
        ? {
            currentIndex:
              (s.currentIndex - 1 + s.queue.length) % s.queue.length,
            currentAudioTime: 0,
          }
        : {}
    ),

  updateTrackInQueue: (tid, newTrack) =>
    set((s) =>
      s.queue[s.currentIndex]?.id === tid
        ? {
            queue: s.queue.map((t) => (t.id === tid ? newTrack : t)),
            originalQueue: s.originalQueue?.map((t) =>
              t.id === tid ? newTrack : t
            ),
            currentAudioUrl: null,
            currentAudioOrigin: null,
          }
        : {
            queue: s.queue.map((t) => (t.id === tid ? newTrack : t)),
            originalQueue: s.originalQueue?.map((t) =>
              t.id === tid ? newTrack : t
            ),
          }
    ),
});
