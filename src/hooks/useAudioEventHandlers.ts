import { useEffect, useRef } from "react";
import { throttle } from "@/lib/utils";
import { useMusicStore } from "@/store/music-store";
import { useAppStore } from "@/store/app-store";
import { useXiaoAiStore } from "@/store/xiaoai-store";
import { useSourceQualityStore } from "@/store/source-quality-store";
import { useHistoryStore } from "@/store/history-store";
import { useOfflineStore } from "@/store/offline-store";
import { MediaSession } from "@jofr/capacitor-media-session";
import toast from "react-hot-toast";
import { logger } from "@/lib/logger";
import { notifyArmReady } from "@/lib/vinyl-arm";

const PAUSE_CONFIRM_DELAY_MS = 200;

export function useAudioEventHandlers(
  audioRef: React.RefObject<HTMLAudioElement | null>,
  isSwitchingTrackRef: React.MutableRefObject<boolean>,
  hasRecordedRef: React.MutableRefObject<boolean>
) {
  const recoveryAttemptedRef = useRef(false);
  const pauseTimerRef = useRef<NodeJS.Timeout | null>(null);

  useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;

    // 缓存 getState 方法以减少代码冗余
    const getMusicState = useMusicStore.getState;

    const toggleLoading = (isLoading: boolean) => {
      const state = getMusicState();
      if (state.isLoading !== isLoading) state.setIsLoading(isLoading);
      if (!isLoading) toast.dismiss("audio-loading");
    };

    const syncPositionState = (rate = audio.playbackRate || 1) => {
      const duration = Math.max(audio.duration || 0, 0);
      MediaSession.setPositionState({
        duration,
        playbackRate: rate,
        position: audio.currentTime,
      }).catch((e) =>
        logger.error("MediaSession", "setPositionState failed", e)
      );
    };

    const clearPauseTimer = () => {
      if (pauseTimerRef.current) clearTimeout(pauseTimerRef.current);
    };

    const handlers: Record<string, EventListener> = {
      timeupdate: throttle(() => {
        if (useXiaoAiStore.getState().castEnabled) return;
        if (isSwitchingTrackRef.current) return;
        if (!audio.paused) clearPauseTimer();

        const state = getMusicState();
        state.setAudioCurrentTime(audio.currentTime);
        if (!audio.paused && !state.isPlaying) state.setIsPlaying(true);

        syncPositionState(audio.paused ? 0 : audio.playbackRate);
      }, 1000),

      durationchange: () => {
        // 投放期间清空本机 src 会触发 durationchange=0/NaN，
        // 而且音箱上报的是裁剪后剩余流的时长，绝不能拿来改总时长；
        // 切回本机时加载器会按音频真实 duration 恢复。
        if (useXiaoAiStore.getState().castEnabled) return;
        const duration = audio.duration;
        if (!Number.isFinite(duration) || duration <= 0) return;
        getMusicState().setDuration(duration);
      },

      ended: () => {
        if (useXiaoAiStore.getState().castEnabled) return;
        syncPositionState(0);
        const state = getMusicState();

        if (state.isRepeat) {
          audio.currentTime = 0;
          audio.play().catch(() => state.setIsPlaying(false));
        } else if (state.queue.length) {
          state.setCurrentIndexAndPlay(
            (state.currentIndex + 1) % state.queue.length
          );
        }
      },

      pause: () => {
        if (useXiaoAiStore.getState().castEnabled) return;
        syncPositionState(0);
        if (isSwitchingTrackRef.current || audio.ended || audio.error) return;

        clearPauseTimer();
        const state = getMusicState();

        // pause 事件触发时 store 仍为播放中 ⇒ 非用户发起(如其他应用抢占音频焦点)
        if (
          useAppStore.getState().allowSimultaneousPlayback &&
          state.isPlaying
        ) {
          logger.info("useAudioEventHandlers", "External pause, resuming");
          audio.play().catch(() => state.setIsPlaying(false));
          return;
        }

        pauseTimerRef.current = setTimeout(() => {
          if (
            isSwitchingTrackRef.current ||
            audio.ended ||
            audio.error ||
            !audio.paused
          )
            return;
          getMusicState().setIsPlaying(false);
        }, PAUSE_CONFIRM_DELAY_MS);
      },

      play: () => {
        clearPauseTimer();
        toggleLoading(false);
        if (audio.paused) return;

        recoveryAttemptedRef.current = false;
        const state = getMusicState();
        const track = state.queue[state.currentIndex];

        if (!state.isPlaying) state.setIsPlaying(true);
        state.resetFailures();

        if (!hasRecordedRef.current && track) {
          hasRecordedRef.current = true;
          useSourceQualityStore.getState().recordSuccess(track.source);
          useHistoryStore.getState().addToHistory(track);

          // 记录远程流媒体缓存
          if (
            track.source !== "local" &&
            audio.src &&
            !/^(blob|capacitor):/.test(audio.src)
          ) {
            useOfflineStore.getState()?.addRecord?.({
              ...track,
              trackId: track.id,
              source: "stream-cache",
              url: audio.src,
              cachedAt: Date.now(),
              trackSource: track.source,
            });
          }
        }
      },

      error: () => {
        clearPauseTimer();
        // 出错必须先落 loading：waiting / loadstart 会把 loading 打开，
        // 若 error 分支不关，第二次失败（recovery 已用尽）就会永远转圈，
        // 既不报错也不跳歌 —— 表现就是「一直加载中」。
        toggleLoading(false);
        const state = getMusicState();

        if (!recoveryAttemptedRef.current && state.queue.length > 0) {
          recoveryAttemptedRef.current = true;
          logger.warn(
            "useAudioEventHandlers",
            "Audio error, attempting URL recovery"
          );
          state.incrementUrlRecoveryKey();
        } else {
          logger.error("useAudioEventHandlers", "Audio error");
          state.setIsPlaying(false);
          syncPositionState(0);
        }
      },

      loadstart: () => toggleLoading(true),
      waiting: () => toggleLoading(true),
      canplay: () => {
        toggleLoading(false);
        notifyArmReady("audio");
      },
      playing: () => {
        clearPauseTimer();
        toggleLoading(false);
        notifyArmReady("audio");
      },
      loadedmetadata: () => {
        toggleLoading(false);
        notifyArmReady("audio");
      },
    };

    Object.entries(handlers).forEach(([event, handler]) =>
      audio.addEventListener(event, handler)
    );

    return () => {
      clearPauseTimer();
      Object.entries(handlers).forEach(([event, handler]) =>
        audio.removeEventListener(event, handler)
      );
    };
  }, [audioRef, isSwitchingTrackRef, hasRecordedRef]);

  return null;
}
