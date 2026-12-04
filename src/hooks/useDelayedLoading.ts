import { useEffect, useState } from "react";

/**
 * 缓冲 loading 的延迟显示：只有 isLoading 持续超过 delayMs 才返回 true。
 *
 * 网络快时 loading 常常只闪零点几秒，直接显示会让进度小球一闪而过、
 * 反而更干扰；延迟后短闪完全不出现，只有真正卡住才转圈。
 */
export function useDelayedLoading(isLoading: boolean, delayMs = 300): boolean {
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    if (!isLoading) return;
    const timer = window.setTimeout(() => setVisible(true), delayMs);
    return () => {
      window.clearTimeout(timer);
      setVisible(false);
    };
  }, [isLoading, delayMs]);

  return isLoading && visible;
}
