import { Speaker } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { cn } from "@/lib/utils";
import { useXiaoAiStore } from "@/store/xiaoai-store";

/** 音量提示停留时长：接近系统音量条自动隐藏的节奏 */
const CAST_VOLUME_HUD_VISIBLE_MS = 1500;

/**
 * 投放期间按手机音量键时原生会拦截系统音量条（改为调音箱音量），
 * 这里在屏幕右侧（靠近实体音量键的高度）补一个竖向音箱音量提示，
 * 用音箱图标明确提示：现在调的是小爱音箱音量，而不是手机音量。
 */
export function CastVolumeHud() {
  const castEnabled = useXiaoAiStore((s) => s.castEnabled);
  const speakerVolume = useXiaoAiStore((s) => s.speakerVolume);
  const [visible, setVisible] = useState(false);
  // 停止投放时立即隐藏：在渲染期同步派生状态，避免在 effect 里同步 setState
  const [lastCastEnabled, setLastCastEnabled] = useState(castEnabled);
  if (lastCastEnabled !== castEnabled) {
    setLastCastEnabled(castEnabled);
    if (!castEnabled) setVisible(false);
  }
  const hideTimerRef = useRef<number | null>(null);

  useEffect(() => {
    const clearHideTimer = () => {
      if (hideTimerRef.current !== null) {
        window.clearTimeout(hideTimerRef.current);
        hideTimerRef.current = null;
      }
    };

    const handleVolumeKey = () => {
      if (!useXiaoAiStore.getState().castEnabled) return;
      setVisible(true);
      clearHideTimer();
      hideTimerRef.current = window.setTimeout(() => {
        hideTimerRef.current = null;
        setVisible(false);
      }, CAST_VOLUME_HUD_VISIBLE_MS);
    };

    window.addEventListener("otter:cast-volume-key", handleVolumeKey);
    return () => {
      window.removeEventListener("otter:cast-volume-key", handleVolumeKey);
      clearHideTimer();
    };
  }, []);

  useEffect(() => {
    if (castEnabled) return;
    if (hideTimerRef.current !== null) {
      window.clearTimeout(hideTimerRef.current);
      hideTimerRef.current = null;
    }
  }, [castEnabled]);

  const volume = Math.max(0, Math.min(100, Math.round(speakerVolume ?? 40)));
  const muted = volume <= 0;
  const shown = castEnabled && visible;

  return (
    <div
      className="pointer-events-none fixed right-3 top-[30%] z-[130] -translate-y-1/2"
      aria-live="polite"
    >
      <div
        data-cast-volume-hud
        data-visible={shown ? "true" : "false"}
        role="status"
        aria-hidden={!shown}
        aria-label={muted ? "音箱已静音" : `音箱音量 ${volume}%`}
        className={cn(
          "flex flex-col items-center gap-1.5 rounded-full border border-border/60 bg-background/85 px-2.5 py-3 shadow-[0_8px_28px_rgba(0,0,0,0.18)] backdrop-blur-xl transition-all duration-200 ease-out",
          shown
            ? "translate-x-0 scale-100 opacity-100"
            : "translate-x-5 scale-90 opacity-0"
        )}
      >
        <Speaker
          className={cn(
            "h-5 w-5",
            muted ? "text-muted-foreground" : "text-foreground"
          )}
        />
        <span className="text-[9px] font-medium leading-none text-muted-foreground">
          音箱
        </span>
        <div className="relative mt-0.5 h-24 w-2.5 overflow-hidden rounded-full bg-muted">
          <div
            className={cn(
              "absolute inset-x-0 bottom-0 rounded-full transition-[height] duration-150 ease-out",
              muted ? "bg-muted-foreground/50" : "bg-primary"
            )}
            style={{ height: `${volume}%` }}
          />
        </div>
        <span
          className={cn(
            "text-2xs font-medium tabular-nums",
            muted ? "text-muted-foreground" : "text-foreground"
          )}
        >
          {muted ? "静音" : `${volume}%`}
        </span>
      </div>
    </div>
  );
}
