"use client";

import * as React from "react";
import { cn } from "@/lib/utils";
import { formatMediaTime } from "@/lib/utils/music";
import { useDelayedLoading } from "@/hooks/useDelayedLoading";
import { findTouchById } from "@/hooks/gesture-axis";
import { useMusicStore } from "@/store/music-store";
import { useShallow } from "zustand/react/shallow";

interface PlayerProgressBarProps {
  className?: string;
  /** 是否显示左右时间文本，默认显示 */
  showTime?: boolean;
}

export function PlayerProgressBar({
  className,
  showTime = true,
}: PlayerProgressBarProps) {
  const { currentTime, duration, seek, isLoading, currentTrackId } =
    useMusicStore(
      useShallow((state) => ({
        currentTime: state.currentAudioTime,
        duration: state.duration,
        seek: state.seek,
        isLoading: state.isLoading,
        currentTrackId: state.queue[state.currentIndex]?.id,
      }))
    );

  const showLoading = useDelayedLoading(isLoading);

  const barRef = React.useRef<HTMLDivElement>(null);
  const [isDragging, setIsDragging] = React.useState(false);
  const [dragTime, setDragTime] = React.useState(0);
  const dragTimeRef = React.useRef(0);
  const dragCleanupRef = React.useRef<(() => void) | null>(null);

  const currentProgress = duration ? (currentTime / duration) * 100 : 0;
  const dragProgress = duration ? (dragTime / duration) * 100 : 0;
  const displayProgress = isDragging ? dragProgress : currentProgress;

  const [prevSnap, setPrevSnap] = React.useState<{
    trackId?: string;
    progress: number;
  }>({
    trackId: currentTrackId,
    progress: displayProgress,
  });
  const disableTransition =
    isDragging ||
    prevSnap.trackId !== currentTrackId ||
    displayProgress < prevSnap.progress ||
    displayProgress === 0;

  if (
    prevSnap.trackId !== currentTrackId ||
    prevSnap.progress !== displayProgress
  ) {
    setPrevSnap({
      trackId: currentTrackId,
      progress: displayProgress,
    });
  }

  const getPercent = (clientX: number) => {
    if (!barRef.current) return 0;
    const { left, width } = barRef.current.getBoundingClientRect();
    return Math.min(Math.max((clientX - left) / width, 0), 1);
  };

  const handleMove = React.useCallback(
    (clientX: number) => {
      const p = getPercent(clientX);
      const time = p * duration;
      setDragTime(time);
      dragTimeRef.current = time;
    },
    [duration]
  );

  const unbindDrag = React.useCallback(() => {
    dragCleanupRef.current?.();
    dragCleanupRef.current = null;
  }, []);

  const handleEnd = React.useCallback(() => {
    unbindDrag();
    seek(dragTimeRef.current);
    setIsDragging(false);
  }, [seek, unbindDrag]);

  const cancelDrag = React.useCallback(() => {
    unbindDrag();
    setIsDragging(false);
  }, [unbindDrag]);

  const handleStart = (clientX: number, touchId: number | null = null) => {
    const p = getPercent(clientX);
    const time = p * duration;
    setDragTime(time);
    dragTimeRef.current = time;
    setIsDragging(true);

    // 立即同步绑定全局监听：等 useEffect 下一帧才绑会漏掉快速拖拽的首个 touchmove，
    // 让 WebView 把手势判成滚动/派发 touchcancel，表现为「有时候拖拽不动」
    unbindDrag();
    const isTrackedTouch = (list: TouchList | undefined) =>
      touchId === null || !list?.length || !!findTouchById(list, touchId);
    const onMouseMove = (e: MouseEvent) => handleMove(e.clientX);
    const onMouseUp = () => handleEnd();
    const onTouchMove = (e: TouchEvent) => {
      if (e.cancelable) e.preventDefault();
      const touch =
        touchId === null ? e.touches[0] : findTouchById(e.touches, touchId);
      if (touch) handleMove(touch.clientX);
    };
    const onTouchEnd = (e: TouchEvent) => {
      if (!isTrackedTouch(e.changedTouches)) return;
      handleEnd();
    };
    const onTouchCancel = (e: TouchEvent) => {
      if (!isTrackedTouch(e.changedTouches)) return;
      // 系统手势打断（来电/边缘返回）：放弃本次拖拽，不落针也不残留拖拽态
      cancelDrag();
    };

    window.addEventListener("mousemove", onMouseMove);
    window.addEventListener("mouseup", onMouseUp);
    window.addEventListener("touchmove", onTouchMove, { passive: false });
    window.addEventListener("touchend", onTouchEnd);
    window.addEventListener("touchcancel", onTouchCancel);
    dragCleanupRef.current = () => {
      window.removeEventListener("mousemove", onMouseMove);
      window.removeEventListener("mouseup", onMouseUp);
      window.removeEventListener("touchmove", onTouchMove);
      window.removeEventListener("touchend", onTouchEnd);
      window.removeEventListener("touchcancel", onTouchCancel);
    };
  };

  React.useEffect(() => unbindDrag, [unbindDrag]);

  return (
    <div className={cn("w-full", className)}>
      <div
        ref={barRef}
        className="group relative w-full py-3 cursor-pointer select-none touch-none flex items-center z-10"
        onMouseDown={(e) => handleStart(e.clientX)}
        onTouchStart={(e) => {
          const touch =
            (e.changedTouches && e.changedTouches[0]) ||
            (e.touches && e.touches[0]) ||
            null;
          if (!touch) return;
          handleStart(
            touch.clientX,
            typeof touch.identifier === "number" ? touch.identifier : null
          );
        }}
      >
        <div className="relative w-full h-1.5 group-hover:h-2 transition-all rounded-full bg-white/20">
          {showLoading && displayProgress < 3 && (
            <div className="pointer-events-none absolute inset-0 overflow-hidden rounded-full">
              <div
                role="status"
                aria-label="加载中"
                data-testid="player-progress-loading"
                className="h-full w-full text-white progress-douyin-loading"
              />
            </div>
          )}
          <div
            className={cn(
              "absolute inset-y-0 left-0 rounded-full flex items-center justify-end player-progress-glow",
              showLoading ? "bg-white/25" : "bg-white",
              !disableTransition && "transition-all"
            )}
            style={{ width: `${displayProgress}%` }}
          >
            {showLoading && displayProgress >= 3 && (
              <div className="pointer-events-none absolute inset-0 overflow-hidden rounded-full">
                <div
                  role="status"
                  aria-label="加载中"
                  data-testid="player-progress-loading"
                  className="h-full w-full text-white progress-douyin-loading"
                />
              </div>
            )}
            {/* 拖拽/悬停/缓冲时显示的小圆点指示器 */}
            <div
              data-testid="player-progress-thumb"
              className={cn(
                "relative z-10 flex w-3 h-3 items-center justify-center bg-white rounded-full shadow-md translate-x-1.5 transition-opacity duration-200",
                showLoading
                  ? "opacity-100"
                  : isDragging
                    ? "opacity-100 scale-110"
                    : "opacity-0 group-hover:opacity-100"
              )}
            />
          </div>
        </div>
      </div>
      {showTime && (
        <div className="relative flex justify-between text-xs text-white/60 font-medium mt-1.5 px-0.5 tracking-wider">
          <span className="flex items-baseline gap-0.5">
            {formatMediaTime(isDragging ? dragTime : currentTime)}
          </span>
          <span>{formatMediaTime(duration)}</span>
        </div>
      )}
    </div>
  );
}
