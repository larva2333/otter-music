import { registerPlugin } from "@capacitor/core";

export interface GestureNavPlugin {
  /** 隐藏底部系统手势条（沉浸式 sticky：边缘上滑仍可临时唤出） */
  hide(): Promise<void>;
  /** 恢复底部系统手势条 */
  show(): Promise<void>;
}

const GestureNav = registerPlugin<GestureNavPlugin>("GestureNav");

export { GestureNav };
