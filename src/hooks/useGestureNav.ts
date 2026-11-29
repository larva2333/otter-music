import { useEffect } from "react";
import { App } from "@capacitor/app";
import { GestureNav } from "@/plugins/gesture-nav";
import { IS_NATIVE } from "@/lib/api/config";
import { logger } from "@/lib/logger";

/**
 * 二级页隐藏底部系统手势条，避免手指操作贴底播放条时误触 Home / 切屏。
 *
 * 只做「沉浸 sticky」：从屏幕边缘上滑仍能临时唤出手势条，几秒后自动收回。
 * Android 不允许普通应用永久禁用系统 Home，这样既防误触也不会困住用户。
 *
 * @param hidden 是否隐藏（二级页 true，tab 页 false）
 */
export function useGestureNav(hidden: boolean) {
  useEffect(() => {
    if (!IS_NATIVE) return;

    const apply = () => {
      // 插件代理按原生上报的方法表转发：方法不存在时直接调用会同步抛
      // TypeError，.catch 接不住。先探测再调。
      const method = hidden ? GestureNav.hide : GestureNav.show;
      if (typeof method !== "function") return;
      void method.call(GestureNav).catch((error) => {
        logger.warn(
          "GestureNav",
          hidden ? "隐藏手势条失败" : "恢复手势条失败",
          error as Error
        );
      });
    };
    apply();

    // 下拉通知栏 / 切到后台再回来，系统可能把手势条恢复显示，重新隐藏
    if (!hidden || typeof App.addListener !== "function") return;
    let listener: { remove(): Promise<void> } | undefined;
    void App.addListener("resume", apply).then((l) => {
      listener = l;
    });
    return () => {
      if (listener) void listener.remove();
      if (typeof GestureNav.show === "function") {
        void GestureNav.show().catch(() => {});
      }
    };
  }, [hidden]);
}
