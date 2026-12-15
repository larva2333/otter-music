import { useState } from "react";
import { Cast } from "lucide-react";
import { IS_NATIVE } from "@/lib/api/config";
import { SettingItem } from "./SettingItem";
import { XiaoAiCastDrawer } from "@/components/XiaoAiCastDrawer";
import { useXiaoAiStore } from "@/store/xiaoai-store";

export function XiaoAiSetting() {
  const [open, setOpen] = useState(false);
  const auth = useXiaoAiStore((s) => s.auth);
  const devices = useXiaoAiStore((s) => s.devices);
  const selectedDeviceId = useXiaoAiStore((s) => s.selectedDeviceId);
  const castEnabled = useXiaoAiStore((s) => s.castEnabled);

  if (!IS_NATIVE) return null;

  const selectedDevice = devices.find((d) => d.deviceID === selectedDeviceId);
  const statusLabel = !auth
    ? "未登录"
    : castEnabled && selectedDevice
      ? `投放中 · ${selectedDevice.alias || selectedDevice.name}`
      : selectedDevice
        ? selectedDevice.alias || selectedDevice.name
        : `UID ${auth.userId}`;

  return (
    <>
      <SettingItem
        icon={Cast}
        title="小爱音箱投放"
        subtitle="登录小米账号，将音乐投放到小爱音箱"
        action={
          <span
            className={
              castEnabled
                ? "text-xs font-medium text-primary truncate max-w-[120px]"
                : "text-xs text-muted-foreground truncate max-w-[120px]"
            }
          >
            {statusLabel}
          </span>
        }
        actionPassThrough
        showChevron
        chevronPosition="end"
        onClick={() => setOpen(true)}
      />
      <XiaoAiCastDrawer open={open} onOpenChange={setOpen} />
    </>
  );
}
