import {
  useCallback,
  useEffect,
  useRef,
  type MouseEvent,
  type PointerEvent,
  type TouchEvent,
} from "react";
import toast from "react-hot-toast";
import { useXiaoAiStore } from "@/store/xiaoai-store";

const LONG_PRESS_MS = 520;
/** 手指/指针移动超过该距离视为滑动，取消长按 */
const MOVE_CANCEL_PX = 12;

/**
 * 「投放到小爱音箱」按钮的长按快捷操作：
 * - 轻点：打开投放抽屉（选择设备/登录/设置）；
 * - 长按：直接切换投放到当前已选音箱（未登录/未选设备时提示并打开抽屉），
 *   与播放条空白处原有长按行为一致。
 * 长按抬手后浏览器补发的 click 会被吞掉，不会误开抽屉。
 */
export function useDirectCastLongPress(onOpenDrawer: () => void) {
  const timerRef = useRef<number | null>(null);
  const startRef = useRef<{ x: number; y: number } | null>(null);
  const longPressFiredRef = useRef(false);

  const clearTimer = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    startRef.current = null;
  }, []);

  useEffect(() => clearTimer, [clearTimer]);

  const performDirectCast = useCallback(() => {
    const xiaoai = useXiaoAiStore.getState();
    if (!xiaoai.auth?.serviceToken || !xiaoai.selectedDeviceId) {
      toast(
        !xiaoai.auth?.serviceToken
          ? "请先登录小米账号"
          : "请先选择要投放的小爱音箱"
      );
      onOpenDrawer();
      return;
    }
    const next = !xiaoai.castEnabled;
    xiaoai.setCastEnabled(next);
    const devName =
      xiaoai.devices.find((d) => d.deviceID === xiaoai.selectedDeviceId)
        ?.name ?? "小爱音箱";
    if (next) {
      toast.success(`已投放到 ${devName}`);
    } else {
      toast("已停止投放，恢复手机播放");
    }
  }, [onOpenDrawer]);

  const begin = useCallback(
    (x: number, y: number) => {
      // 同一次触摸 pointerdown + touchstart 只开一个计时
      if (timerRef.current !== null) return;
      longPressFiredRef.current = false;
      startRef.current = { x, y };
      timerRef.current = window.setTimeout(() => {
        timerRef.current = null;
        longPressFiredRef.current = true;
        performDirectCast();
      }, LONG_PRESS_MS);
    },
    [performDirectCast]
  );

  const onTouchStart = useCallback(
    (e: TouchEvent<HTMLButtonElement>) => {
      e.stopPropagation();
      const touch = e.touches[0];
      if (touch) begin(touch.clientX, touch.clientY);
    },
    [begin]
  );

  const onTouchMove = useCallback(
    (e: TouchEvent<HTMLButtonElement>) => {
      const touch = e.touches[0];
      const start = startRef.current;
      if (!touch || !start) return;
      if (
        Math.hypot(touch.clientX - start.x, touch.clientY - start.y) >
        MOVE_CANCEL_PX
      ) {
        clearTimer();
      }
    },
    [clearTimer]
  );

  const onTouchEnd = useCallback(
    (e: TouchEvent<HTMLButtonElement>) => {
      e.stopPropagation();
      clearTimer();
    },
    [clearTimer]
  );

  const onTouchCancel = useCallback(
    (e: TouchEvent<HTMLButtonElement>) => {
      e.stopPropagation();
      clearTimer();
    },
    [clearTimer]
  );

  const onPointerDown = useCallback(
    (e: PointerEvent<HTMLButtonElement>) => {
      e.stopPropagation();
      // 触摸统一走 touchstart（pointerdown 与 touchstart 坐标一致，避免重复计时）
      if (e.pointerType === "touch") return;
      begin(e.clientX, e.clientY);
    },
    [begin]
  );

  const onPointerUp = useCallback(
    (e: PointerEvent<HTMLButtonElement>) => {
      e.stopPropagation();
      if (e.pointerType === "touch") return;
      clearTimer();
    },
    [clearTimer]
  );

  const onClick = useCallback(
    (e: MouseEvent<HTMLButtonElement>) => {
      e.stopPropagation();
      if (longPressFiredRef.current) {
        longPressFiredRef.current = false;
        return;
      }
      onOpenDrawer();
    },
    [onOpenDrawer]
  );

  const onContextMenu = useCallback((e: MouseEvent<HTMLButtonElement>) => {
    // 拦住 Android WebView 长按弹出的上下文菜单/文字选择
    e.preventDefault();
    e.stopPropagation();
  }, []);

  return {
    onTouchStart,
    onTouchMove,
    onTouchEnd,
    onTouchCancel,
    onPointerDown,
    onPointerUp,
    onClick,
    onContextMenu,
  };
}
