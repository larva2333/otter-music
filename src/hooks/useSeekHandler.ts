import { useEffect } from "react";
import { useMusicStore } from "@/store/music-store";
import { useXiaoAiStore } from "@/store/xiaoai-store";

export function useSeekHandler(
  audioRef: React.RefObject<HTMLAudioElement | null>
) {
  const seekTargetTime = useMusicStore((s) => s.seekTargetTime);
  const seekTimestamp = useMusicStore((s) => s.seekTimestamp);
  const setAudioCurrentTime = useMusicStore((s) => s.setAudioCurrentTime);
  const clearSeekTargetTime = useMusicStore((s) => s.clearSeekTargetTime);
  // 投放中 seek 由 useXiaoAiCast 通过重推裁剪流处理；这里不能先动本机暂停的
  // audio.currentTime 或抢先清掉 seekTargetTime，否则投放侧可能收不到这次 seek
  const castHandlesSeek = useXiaoAiStore(
    (s) => s.castEnabled && Boolean(s.selectedDeviceId)
  );

  useEffect(() => {
    const audio = audioRef.current;
    if (!audio || castHandlesSeek || seekTimestamp === 0 || seekTargetTime < 0)
      return;

    if (Number.isFinite(seekTargetTime)) {
      audio.currentTime = seekTargetTime;
      setAudioCurrentTime(seekTargetTime);
      clearSeekTargetTime();
    }
  }, [
    seekTargetTime,
    seekTimestamp,
    setAudioCurrentTime,
    clearSeekTargetTime,
    castHandlesSeek,
  ]); // eslint-disable-line react-hooks/exhaustive-deps
}
