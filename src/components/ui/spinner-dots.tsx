import type { CSSProperties } from "react";
import { cn } from "@/lib/utils";

const SPOKES = Array.from({ length: 12 }, (_, i) => i);

/**
 * 进度小球内部的 iOS 风格齿轮：12 根辐条亮度依次递减，整体匀速旋转。
 * 辐条加粗到在 12px 小球里也能看清；颜色走 currentColor。
 */
export function SpinnerDots({
  className,
  style,
}: {
  className?: string;
  style?: CSSProperties;
}) {
  return (
    <svg
      viewBox="0 0 24 24"
      role="status"
      aria-label="加载中"
      className={cn("animate-spin", className)}
      style={style}
    >
      {SPOKES.map((i) => (
        <line
          key={i}
          x1="12"
          y1="1.5"
          x2="12"
          y2="6"
          stroke="currentColor"
          strokeWidth="3"
          strokeLinecap="round"
          opacity={1 - i / SPOKES.length}
          transform={`rotate(${i * 30} 12 12)`}
        />
      ))}
    </svg>
  );
}
