import { useEffect, useRef } from "react";
import { useMusicStore } from "@/store/music-store";
import { useXiaoAiStore } from "@/store/xiaoai-store";
import { logger } from "@/lib/logger";
import { fadeOutAndPause, restoreVolume } from "@/lib/audio-fade";

export function useAudioPlaybackControl(
  audioRef: React.RefObject<HTMLAudioElement | null>,
  isSwitchingTrackRef: React.MutableRefObject<boolean>
) {
  const isPlaying = useMusicStore((s) => s.isPlaying);
  const setIsPlaying = useMusicStore((s) => s.setIsPlaying);
  const castEnabled = useXiaoAiStore((s) => s.castEnabled);
  const prevCastEnabledRef = useRef(castEnabled);

  useEffect(() => {
    const audio = audioRef.current;
    const wasCasting = prevCastEnabledRef.current;
    prevCastEnabledRef.current = castEnabled;
    if (!audio) return;

    if (!isPlaying || castEnabled) {
      // 硬 pause 会截断解码器输出（一声 pop），系统音频通路的残留缓冲
      // 听起来就是「尾音」。暂停走平滑淡出 + 静音排空后再 pause，
      // 音量停在 0，恢复播放时由 restoreVolume 同步写回。
      void fadeOutAndPause(audio);
      return;
    }

    // 刚停止投放：不要用音频元素里残留的投放前旧位置直接起播，
    // 交给加载器的本地直链接管流程按最新进度对齐后再播
    if (wasCasting) return;
    if (isSwitchingTrackRef.current) return;
    if (!audio.src) return;
    // 无论当前 audio.paused 与否都要先同步还原音量并作废进行中的淡出/排空：
    // 若用户在淡出尚未 pause() 的窗口内立刻点恢复，必须打断旧淡出，
    // 否则旧定时器会在几十毫秒后把音量压回 0 并暂停。
    restoreVolume(audio, useMusicStore.getState().volume);
    if (audio.paused) {
      audio.play().catch((e) => {
        logger.error("useAudioPlaybackControl", "Resume play failed", e);
        if (audio.paused) {
          setIsPlaying(false);
        }
      });
    }
  }, [isPlaying, castEnabled, setIsPlaying]); // eslint-disable-line react-hooks/exhaustive-deps
}
