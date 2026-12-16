import { useEffect, useRef, useState } from "react";
import { User } from "lucide-react";
import { IS_NATIVE } from "@/lib/api/config";
import { AccountRowAction } from "./AccountRowAction";
import { SettingItem } from "./SettingItem";
import { XiaoAiCastDrawer } from "@/components/XiaoAiCastDrawer";
import { fetchXiaomiUserProfile } from "@/lib/xiaoai/mina-client";
import { useXiaoAiStore } from "@/store/xiaoai-store";

export function XiaoAiSetting() {
  const [open, setOpen] = useState(false);
  const auth = useXiaoAiStore((s) => s.auth);
  const setProfile = useXiaoAiStore((s) => s.setProfile);
  const devices = useXiaoAiStore((s) => s.devices);
  const selectedDeviceId = useXiaoAiStore((s) => s.selectedDeviceId);
  const castEnabled = useXiaoAiStore((s) => s.castEnabled);
  const fetchedUserIdRef = useRef<string | null>(null);

  useEffect(() => {
    const userId = auth?.userId;
    if (!IS_NATIVE || !userId) {
      fetchedUserIdRef.current = null;
      return;
    }
    if (auth.nickname && auth.avatarUrl) return;
    if (fetchedUserIdRef.current === userId) return;
    fetchedUserIdRef.current = userId;

    let cancelled = false;
    void fetchXiaomiUserProfile(userId).then((profile) => {
      if (!cancelled && profile) {
        setProfile(profile);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [auth?.userId, auth?.nickname, auth?.avatarUrl, setProfile]);

  if (!IS_NATIVE) return null;

  const selectedDevice = devices.find((d) => d.deviceID === selectedDeviceId);
  const accountLabel = auth ? auth.nickname || `UID ${auth.userId}` : "";
  const subtitle = !auth
    ? "登录后可将音乐投放到小爱音箱"
    : castEnabled && selectedDevice
      ? `${accountLabel} · 投放中 · ${selectedDevice.alias || selectedDevice.name}`
      : selectedDevice
        ? `${accountLabel} · ${selectedDevice.alias || selectedDevice.name}`
        : accountLabel;

  return (
    <>
      <SettingItem
        icon={User}
        title="小米账号"
        subtitle={subtitle}
        action={
          <AccountRowAction
            loggedIn={Boolean(auth)}
            avatarUrl={auth?.avatarUrl}
            alt={auth?.nickname || "小米账号"}
            fallback={auth?.nickname?.[0] || "米"}
            onClick={() => setOpen(true)}
          />
        }
      />
      <XiaoAiCastDrawer open={open} onOpenChange={setOpen} />
    </>
  );
}
