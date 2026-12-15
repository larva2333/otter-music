import { useCallback, useEffect, useRef, useState } from "react";
import {
  Camera,
  Cast,
  Loader2,
  LogOut,
  Pause,
  Play,
  QrCode,
  RefreshCw,
  SkipBack,
  SkipForward,
  Speaker,
  Square,
  Volume2,
  Wifi,
} from "lucide-react";
import { QRCodeSVG } from "qrcode.react";
import toast from "react-hot-toast";
import {
  Drawer,
  DrawerContent,
  DrawerDescription,
  DrawerHeader,
  DrawerTitle,
} from "@/components/ui/drawer";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Slider } from "@/components/ui/slider";
import { Switch } from "@/components/ui/switch";
import { confirmDialog } from "@/components/ui/confirm-dialog";
import { cn } from "@/lib/utils";
import { openXiaomiLogin } from "@/plugins/webview-login";
import {
  XiaoAi,
  isXiaoAiSupported,
  type QrLoginStartResult,
} from "@/plugins/xiaoai";
import {
  getDeviceList,
  parseXiaomiCookie,
  playerPause,
  playerPlay,
  playerSetVolume,
  playerStop,
  shouldUsePlayMusicApi,
} from "@/lib/xiaoai/mina-client";
import { useMusicStore } from "@/store/music-store";
import { useXiaoAiStore, type XiaoAiDevice } from "@/store/xiaoai-store";

interface XiaoAiCastDrawerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export function XiaoAiCastDrawer({
  open,
  onOpenChange,
}: XiaoAiCastDrawerProps) {
  const {
    auth,
    devices,
    selectedDeviceId,
    compatibilityMap,
    proxyAllStreams,
    voiceCommandEnabled,
    castEnabled,
    castingState,
    speakerVolume,
    lastError,
    setAuth,
    logout,
    setDevices,
    setSelectedDeviceId,
    setDeviceCompatibility,
    setProxyAllStreams,
    setVoiceCommandEnabled,
    setCastEnabled,
    setSpeakerVolume,
  } = useXiaoAiStore();

  const [loadingDevices, setLoadingDevices] = useState(false);
  const [loggingIn, setLoggingIn] = useState(false);
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [loginMode, setLoginMode] = useState<"qr" | "password" | "webview">(
    "qr"
  );
  const [qrState, setQrState] = useState<QrLoginStartResult | null>(null);
  const [qrLoading, setQrLoading] = useState(false);
  const [qrExpired, setQrExpired] = useState(false);
  const [qrError, setQrError] = useState<string | null>(null);
  const [sendingCmd, setSendingCmd] = useState(false);
  const autoTriedOpenRef = useRef(false);
  const isPlaying = useMusicStore((s) => s.isPlaying);

  const selectedDevice = devices.find((d) => d.deviceID === selectedDeviceId);

  const refreshDevices = useCallback(async () => {
    if (!useXiaoAiStore.getState().auth) return;
    setLoadingDevices(true);
    try {
      const list = await getDeviceList();
      setDevices(list);
      if (list.length === 0) {
        toast("当前账号下未找到小爱音箱设备");
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : "获取设备列表失败";
      toast.error(msg);
    } finally {
      setLoadingDevices(false);
    }
  }, [setDevices]);

  useEffect(() => {
    if (!open) {
      autoTriedOpenRef.current = false;
      return;
    }
    if (
      auth &&
      devices.length === 0 &&
      !loadingDevices &&
      !autoTriedOpenRef.current
    ) {
      autoTriedOpenRef.current = true;
      void refreshDevices();
    }
  }, [open, auth, devices.length, loadingDevices, refreshDevices]);

  const handlePasswordLogin = async () => {
    if (!isXiaoAiSupported()) {
      toast.error("当前安装包未包含小爱投放原生插件，请先同步构建 Android 端");
      return;
    }
    const user = username.trim();
    if (!user || !password) {
      toast.error("请输入小米账号和密码");
      return;
    }
    setLoggingIn(true);
    try {
      const res = await XiaoAi.loginWithPassword({
        username: user,
        password,
      });

      if (res.needVerify && res.notificationUrl) {
        toast("需要二次安全验证，请在弹出的页面中完成验证");
        const verifyResult = await openXiaomiLogin(res.notificationUrl);
        if (!verifyResult?.cookie) return;
        const ok = await completeLoginFromWebViewCookie(verifyResult.cookie);
        if (!ok) {
          toast.error("验证后未获取到完整登录凭证，请重试");
          return;
        }
        toast.success("小米账号登录成功");
        await refreshDevices();
        return;
      }

      if (!res.userId || !res.serviceToken) {
        toast.error("未获取到小米账号登录凭证，请重试");
        return;
      }

      setAuth({
        userId: res.userId,
        serviceToken: res.serviceToken,
        passToken: res.passToken,
        deviceId: res.deviceId,
      });
      setPassword("");
      toast.success("小米账号登录成功");
      await refreshDevices();
    } catch (err) {
      const msg = err instanceof Error ? err.message : "登录失败，请重试";
      toast.error(msg);
    } finally {
      setLoggingIn(false);
    }
  };

  const completeLoginFromWebViewCookie = async (
    cookieStr: string
  ): Promise<boolean> => {
    const kv = new Map<string, string>();
    for (const part of cookieStr.split(";")) {
      const idx = part.indexOf("=");
      if (idx <= 0) continue;
      const k = part.slice(0, idx).trim();
      const v = part.slice(idx + 1).trim();
      if (k && v && v.toUpperCase() !== "EXPIRED") kv.set(k, v);
    }
    const userId = kv.get("userId") || kv.get("cUserId");
    const passToken = kv.get("passToken");

    // api2.mina.mi.com 下拿到的 serviceToken 可直接使用；
    // 若仅拿到 V1_passport token 则用 passToken 换取 micoapi serviceToken
    const direct = parseXiaomiCookie(cookieStr);
    if (direct && !direct.serviceToken.includes("V1_passport")) {
      setAuth(direct);
      return true;
    }

    if (userId && passToken) {
      const refreshed = await XiaoAi.refreshServiceToken({
        userId,
        passToken,
        deviceId: kv.get("deviceId"),
      });
      setAuth({
        userId: refreshed.userId,
        serviceToken: refreshed.serviceToken,
        passToken: refreshed.passToken || passToken,
        deviceId: refreshed.deviceId,
      });
      return true;
    }

    if (direct) {
      setAuth(direct);
      return true;
    }
    return false;
  };

  const handleWebViewLogin = async () => {
    if (!isXiaoAiSupported()) {
      toast.error("当前安装包未包含小爱投放原生插件，请先同步构建 Android 端");
      return;
    }
    setLoggingIn(true);
    try {
      const result = await openXiaomiLogin();
      if (!result?.cookie) return;

      const ok = await completeLoginFromWebViewCookie(result.cookie);
      if (!ok) {
        toast.error("未获取到小米账号 passToken，请重试");
        return;
      }

      toast.success("小米账号登录成功");
      await refreshDevices();
    } catch (err) {
      const msg = err instanceof Error ? err.message : "登录失败，请重试";
      toast.error(msg);
    } finally {
      setLoggingIn(false);
    }
  };

  const handleLogout = async () => {
    const ok = await confirmDialog({
      title: "确定要退出小米账号吗？",
      description: "退出后将停止当前小爱音箱投放。",
      destructive: true,
      confirmText: "退出",
    });
    if (!ok) return;
    logout();
    toast.success("已退出小米账号");
  };

  const handleSelectDevice = (device: XiaoAiDevice) => {
    if (!isXiaoAiSupported()) {
      toast.error("当前环境不支持小爱音箱投放");
      return;
    }
    const wasEnabled = castEnabled;
    setSelectedDeviceId(device.deviceID);
    setCastEnabled(true);
    if (!wasEnabled && useMusicStore.getState().queue.length > 0) {
      useMusicStore.getState().incrementUrlRecoveryKey();
    }
    toast.success(`已切换投放到 ${device.alias || device.name}`);
  };

  const handleVolumeCommit = async (values: number[]) => {
    const raw = values[0];
    if (typeof raw !== "number" || !selectedDeviceId) return;
    const xiaoai = useXiaoAiStore.getState();
    if (raw <= 0) {
      // 固件最低可听音量是 5（设 0 仍会出声）；0% 通过暂停音箱实现真正静音
      xiaoai.setSpeakerVolume(0);
      xiaoai.setSpeakerMuted(true);
      try {
        await playerPause(selectedDeviceId);
        const latest = useXiaoAiStore.getState();
        if (
          latest.selectedDeviceId === selectedDeviceId &&
          latest.speakerMuted
        ) {
          latest.setSpeakerPausedByMute(true);
          if (latest.castEnabled) latest.setCastingState("paused");
        }
      } catch (err) {
        toast.error(err instanceof Error ? err.message : "调节音量失败");
      }
      return;
    }
    const target = Math.max(5, Math.min(100, Math.round(raw)));
    const wasPausedByMute = xiaoai.speakerPausedByMute;
    xiaoai.setSpeakerVolume(target);
    xiaoai.setSpeakerMuted(false);
    xiaoai.setSpeakerPausedByMute(false);
    try {
      await playerSetVolume(selectedDeviceId, target);
      if (
        wasPausedByMute &&
        useMusicStore.getState().isPlaying &&
        useXiaoAiStore.getState().castEnabled
      ) {
        await playerPlay(selectedDeviceId);
        useXiaoAiStore.getState().setCastingState("playing");
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "调节音量失败");
    }
  };

  const runSpeakerCommand = async (
    action: () => Promise<void>,
    successMsg?: string
  ) => {
    if (!selectedDeviceId || sendingCmd) return;
    setSendingCmd(true);
    try {
      await action();
      if (successMsg) toast.success(successMsg);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "指令发送失败");
    } finally {
      setSendingCmd(false);
    }
  };

  const loadQrCode = useCallback(async () => {
    if (!isXiaoAiSupported()) return;
    setQrLoading(true);
    setQrExpired(false);
    setQrError(null);
    try {
      const res = await XiaoAi.startQrLogin();
      setQrState(res);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "获取二维码失败";
      setQrError(msg);
      toast.error(msg);
    } finally {
      setQrLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!open || auth || loginMode !== "qr") return;
    if (!qrState && !qrLoading && !qrExpired && !qrError) {
      void loadQrCode();
    }
  }, [
    open,
    auth,
    loginMode,
    qrState,
    qrLoading,
    qrExpired,
    qrError,
    loadQrCode,
  ]);

  useEffect(() => {
    if (!open || auth || loginMode !== "qr" || !qrState || qrExpired) {
      return;
    }
    let cancelled = false;
    const loop = async () => {
      while (!cancelled) {
        try {
          const poll = await XiaoAi.pollQrLogin({
            pollUrl: qrState.pollUrl,
            deviceId: qrState.deviceId,
          });
          if (cancelled) return;
          if (poll.expired) {
            setQrExpired(true);
            return;
          }
          if (poll.done && poll.userId && poll.serviceToken) {
            setAuth({
              userId: poll.userId,
              serviceToken: poll.serviceToken,
              passToken: poll.passToken,
              deviceId: poll.deviceId,
            });
            setQrState(null);
            toast.success("小米账号登录成功");
            await refreshDevices();
            return;
          }
        } catch (err) {
          if (cancelled) return;
          toast.error(err instanceof Error ? err.message : "扫码轮询失败");
          return;
        }
      }
    };
    void loop();
    return () => {
      cancelled = true;
    };
  }, [open, auth, loginMode, qrState, qrExpired, setAuth, refreshDevices]);

  const isCompatibilityOn = selectedDevice
    ? shouldUsePlayMusicApi(
        selectedDevice.hardware,
        compatibilityMap[selectedDevice.deviceID]
      )
    : false;

  return (
    <Drawer open={open} onOpenChange={onOpenChange}>
      <DrawerContent data-xiaoai-cast-drawer="" className="max-h-[85vh]">
        <DrawerHeader className="pb-2">
          <DrawerTitle className="flex items-center gap-2">
            <Cast className="h-5 w-5 text-primary" />
            投放到小爱音箱
          </DrawerTitle>
          <DrawerDescription className="sr-only">
            投放到小爱音箱
          </DrawerDescription>
        </DrawerHeader>

        <div className="px-4 pb-6 space-y-4 overflow-y-auto">
          {!auth ? (
            <div className="rounded-xl border border-border/60 bg-muted/30 p-4 space-y-4">
              <div className="flex items-center gap-3">
                <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-primary/10 text-primary">
                  <Speaker className="h-5 w-5" />
                </div>
                <div className="min-w-0">
                  <p className="text-sm font-medium">登录小米账号以发现音箱</p>
                  <p className="text-xs text-muted-foreground">
                    仅在本地保存会话凭证，用于调用小米 MiNA 接口
                  </p>
                </div>
              </div>

              <div className="grid grid-cols-3 gap-1 rounded-lg bg-muted p-1 text-xs">
                <button
                  type="button"
                  onClick={() => setLoginMode("qr")}
                  className={cn(
                    "rounded-md py-1.5 font-medium transition-colors",
                    loginMode === "qr"
                      ? "bg-background text-foreground shadow-xs"
                      : "text-muted-foreground"
                  )}
                >
                  扫码 / 米家
                </button>
                <button
                  type="button"
                  onClick={() => setLoginMode("password")}
                  className={cn(
                    "rounded-md py-1.5 font-medium transition-colors",
                    loginMode === "password"
                      ? "bg-background text-foreground shadow-xs"
                      : "text-muted-foreground"
                  )}
                >
                  账号密码
                </button>
                <button
                  type="button"
                  onClick={() => setLoginMode("webview")}
                  className={cn(
                    "rounded-md py-1.5 font-medium transition-colors",
                    loginMode === "webview"
                      ? "bg-background text-foreground shadow-xs"
                      : "text-muted-foreground"
                  )}
                >
                  网页授权
                </button>
              </div>

              {loginMode === "qr" ? (
                <div className="flex flex-col items-center gap-3 py-1">
                  <div className="relative flex h-44 w-44 items-center justify-center rounded-xl bg-white p-3 shadow-xs">
                    {qrLoading ? (
                      <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
                    ) : qrState?.loginUrl ? (
                      <QRCodeSVG value={qrState.loginUrl} size={152} />
                    ) : qrState?.qr ? (
                      <img
                        src={qrState.qr}
                        alt="小米登录二维码"
                        className="h-full w-full object-contain"
                      />
                    ) : (
                      <QrCode className="h-10 w-10 text-muted-foreground/50" />
                    )}
                    {(qrExpired || qrError) && (
                      <button
                        type="button"
                        onClick={loadQrCode}
                        className="absolute inset-0 flex flex-col items-center justify-center gap-1 rounded-xl bg-black/70 px-2 text-center text-white text-xs font-medium"
                      >
                        <RefreshCw className="h-5 w-5" />
                        {qrExpired
                          ? "二维码已过期，点击刷新"
                          : "获取失败，点击重试"}
                      </button>
                    )}
                  </div>
                  <p className="text-xs text-muted-foreground text-center">
                    请使用手机米家 App / 小米相机扫码，或点击下方按钮直接授权
                  </p>
                  <div className="flex w-full gap-2">
                    {qrState && (
                      <Button
                        className="flex-1"
                        onClick={async () => {
                          try {
                            await XiaoAi.openScannerWithQr({
                              qrUrl: qrState.qr,
                            });
                          } catch (e) {
                            toast.error(
                              e instanceof Error ? e.message : "无法打开扫一扫"
                            );
                          }
                        }}
                      >
                        <Camera className="mr-1.5 h-4 w-4" />
                        相机扫码
                      </Button>
                    )}
                    <Button
                      variant="outline"
                      size="icon"
                      onClick={loadQrCode}
                      disabled={qrLoading}
                      aria-label="刷新二维码"
                    >
                      <RefreshCw
                        className={cn("h-4 w-4", qrLoading && "animate-spin")}
                      />
                    </Button>
                  </div>
                </div>
              ) : loginMode === "password" ? (
                <div className="space-y-2.5">
                  <Input
                    value={username}
                    onChange={(e) => setUsername(e.target.value)}
                    placeholder="小米账号（手机号 / 邮箱 / 小米ID）"
                    autoComplete="username"
                    disabled={loggingIn}
                  />
                  <Input
                    type="password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="密码"
                    autoComplete="current-password"
                    disabled={loggingIn}
                  />
                  <Button
                    className="w-full"
                    onClick={handlePasswordLogin}
                    disabled={loggingIn}
                  >
                    {loggingIn ? (
                      <>
                        <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                        正在登录...
                      </>
                    ) : (
                      "登录小米账号"
                    )}
                  </Button>
                </div>
              ) : (
                <Button
                  className="w-full"
                  onClick={handleWebViewLogin}
                  disabled={loggingIn}
                >
                  {loggingIn ? (
                    <>
                      <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                      正在打开小米登录...
                    </>
                  ) : (
                    "打开小米登录页"
                  )}
                </Button>
              )}
            </div>
          ) : (
            <>
              {/* 账号栏 */}
              <div className="flex items-center justify-between rounded-xl border border-border/60 bg-card/60 px-3.5 py-2.5">
                <div className="min-w-0">
                  <p className="text-xs text-muted-foreground">
                    已登录小米账号
                  </p>
                  <p className="text-sm font-medium truncate">
                    UID: {auth.userId}
                  </p>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  <Button
                    variant="ghost"
                    size="icon"
                    className="h-8 w-8"
                    onClick={refreshDevices}
                    disabled={loadingDevices}
                    aria-label="刷新设备"
                  >
                    <RefreshCw
                      className={cn(
                        "h-4 w-4",
                        loadingDevices && "animate-spin"
                      )}
                    />
                  </Button>
                  <Button
                    variant="ghost"
                    size="icon"
                    className="h-8 w-8 text-destructive hover:text-destructive"
                    onClick={handleLogout}
                    aria-label="退出登录"
                  >
                    <LogOut className="h-4 w-4" />
                  </Button>
                </div>
              </div>

              {/* 设备列表 */}
              <div className="space-y-2">
                <div className="flex items-center justify-between px-1">
                  <span className="text-xs font-medium text-muted-foreground">
                    选择播放设备 ({devices.length})
                  </span>
                  {castEnabled && (
                    <span className="text-xs text-primary font-medium">
                      {castingState === "connecting"
                        ? "连接推流中..."
                        : castingState === "error"
                          ? "投放异常"
                          : "正在投放"}
                    </span>
                  )}
                </div>

                {loadingDevices && devices.length === 0 ? (
                  <div className="flex items-center justify-center py-8 text-sm text-muted-foreground">
                    <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                    正在加载小爱音箱列表...
                  </div>
                ) : devices.length === 0 ? (
                  <div className="rounded-xl border border-dashed border-border p-4 text-center text-xs text-muted-foreground">
                    未找到小爱音箱，请确认账号下已绑定设备后点击右上角刷新
                  </div>
                ) : (
                  <div className="space-y-2">
                    {devices.map((device) => {
                      const isSelected = device.deviceID === selectedDeviceId;
                      const isActive = castEnabled && isSelected;
                      const isOnline = device.presence === "online";
                      return (
                        <button
                          key={device.deviceID}
                          type="button"
                          onClick={() => handleSelectDevice(device)}
                          className={cn(
                            "w-full flex items-center justify-between rounded-xl border px-3.5 py-3 text-left transition-colors",
                            isActive
                              ? "border-primary bg-primary/10"
                              : "border-border/60 bg-card/50 hover:bg-accent/50"
                          )}
                        >
                          <div className="flex items-center gap-3 min-w-0">
                            <div
                              className={cn(
                                "flex h-9 w-9 shrink-0 flex-[0_0_36px] min-w-9 min-h-9 items-center justify-center rounded-lg",
                                isActive
                                  ? "bg-primary text-primary-foreground"
                                  : "bg-muted text-muted-foreground"
                              )}
                            >
                              <Speaker className="h-4 w-4" />
                            </div>
                            <div className="min-w-0">
                              <p className="text-sm font-medium truncate">
                                {device.alias || device.name}
                              </p>
                              <p className="text-xs text-muted-foreground flex items-center gap-1.5">
                                <span
                                  className={cn(
                                    "inline-block h-1.5 w-1.5 rounded-full",
                                    isOnline
                                      ? "bg-emerald-500"
                                      : "bg-muted-foreground/40"
                                  )}
                                />
                                <span>{device.hardware || "XiaoAi"}</span>
                                {!isOnline && device.presence && (
                                  <span>· 离线</span>
                                )}
                              </p>
                            </div>
                          </div>
                          {isActive && (
                            <span className="text-xs font-medium text-primary shrink-0 ml-2">
                              投放中
                            </span>
                          )}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>

              {lastError && castEnabled && (
                <div className="rounded-lg bg-destructive/10 px-3 py-2 text-xs text-destructive">
                  {lastError}
                </div>
              )}

              {/* 音箱指令与控制 */}
              {selectedDevice && (
                <div className="rounded-xl border border-border/60 bg-card/50 divide-y divide-border/50">
                  <div className="p-3.5 space-y-3">
                    <p className="text-xs font-medium text-muted-foreground">
                      音箱指令
                    </p>
                    <div className="grid grid-cols-4 gap-2">
                      <Button
                        variant="secondary"
                        size="sm"
                        className="h-9 gap-1 text-xs"
                        disabled={sendingCmd}
                        onClick={() => {
                          const ms = useMusicStore.getState();
                          if (ms.queue.length === 0) return;
                          ms.setCurrentIndexAndPlay(
                            (ms.currentIndex - 1 + ms.queue.length) %
                              ms.queue.length
                          );
                        }}
                      >
                        <SkipBack className="h-3.5 w-3.5" />
                        上一首
                      </Button>
                      <Button
                        variant="secondary"
                        size="sm"
                        className="h-9 gap-1 text-xs"
                        disabled={sendingCmd}
                        onClick={() => {
                          const ms = useMusicStore.getState();
                          if (castEnabled) {
                            ms.togglePlay();
                          } else {
                            void runSpeakerCommand(
                              () =>
                                isPlaying
                                  ? playerPause(selectedDevice.deviceID)
                                  : playerPlay(selectedDevice.deviceID),
                              isPlaying ? "已发送暂停指令" : "已发送播放指令"
                            );
                          }
                        }}
                      >
                        {isPlaying ? (
                          <>
                            <Pause className="h-3.5 w-3.5" />
                            暂停
                          </>
                        ) : (
                          <>
                            <Play className="h-3.5 w-3.5" />
                            播放
                          </>
                        )}
                      </Button>
                      <Button
                        variant="secondary"
                        size="sm"
                        className="h-9 gap-1 text-xs"
                        disabled={sendingCmd}
                        onClick={() => {
                          const ms = useMusicStore.getState();
                          if (ms.queue.length === 0) return;
                          ms.setCurrentIndexAndPlay(
                            (ms.currentIndex + 1) % ms.queue.length
                          );
                        }}
                      >
                        <SkipForward className="h-3.5 w-3.5" />
                        下一首
                      </Button>
                      <Button
                        variant="secondary"
                        size="sm"
                        className="h-9 gap-1 text-xs"
                        disabled={sendingCmd}
                        onClick={() =>
                          void runSpeakerCommand(async () => {
                            await playerStop(selectedDevice.deviceID);
                            if (castEnabled) {
                              useMusicStore.getState().setIsPlaying(false);
                            }
                          }, "已停止音箱播放")
                        }
                      >
                        <Square className="h-3.5 w-3.5" />
                        停止
                      </Button>
                    </div>
                  </div>

                  <div className="p-3.5 space-y-2.5">
                    <div className="flex items-center justify-between text-xs">
                      <span className="flex items-center gap-1.5 text-muted-foreground">
                        <Volume2 className="h-3.5 w-3.5" />
                        音箱音量
                      </span>
                      <span className="font-medium tabular-nums">
                        {speakerVolume === 0
                          ? "静音"
                          : `${speakerVolume ?? "--"}%`}
                      </span>
                    </div>
                    <Slider
                      value={[speakerVolume ?? 40]}
                      min={0}
                      max={100}
                      step={5}
                      onValueChange={(v) => setSpeakerVolume(v[0] ?? 40)}
                      onValueCommit={handleVolumeCommit}
                    />
                  </div>

                  <div className="flex items-center justify-between p-3.5 gap-3">
                    <div className="min-w-0">
                      <p className="text-sm font-medium">播放接口兼容模式</p>
                      <p className="text-xs text-muted-foreground">
                        部分型号需走 player_play_music（无声音时可切换）
                      </p>
                    </div>
                    <Switch
                      checked={isCompatibilityOn}
                      onCheckedChange={(checked) => {
                        setDeviceCompatibility(
                          selectedDevice.deviceID,
                          checked
                        );
                      }}
                    />
                  </div>

                  <div className="flex items-center justify-between p-3.5 gap-3">
                    <div className="min-w-0">
                      <p className="text-sm font-medium flex items-center gap-1.5">
                        <Wifi className="h-3.5 w-3.5 text-muted-foreground" />
                        局域网手机中转全部音频
                      </p>
                      <p className="text-xs text-muted-foreground">
                        本地/B站默认中转；直链播不出时可开启全量中转
                      </p>
                    </div>
                    <Switch
                      checked={proxyAllStreams}
                      onCheckedChange={setProxyAllStreams}
                    />
                  </div>

                  <div className="flex items-center justify-between p-3.5 gap-3">
                    <div className="min-w-0">
                      <p className="text-sm font-medium">小爱语音点歌监听</p>
                      <p className="text-xs text-muted-foreground">
                        对小爱说「播放周杰伦的歌」「播放晴天」「下一首」自动接管点歌
                      </p>
                    </div>
                    <Switch
                      checked={voiceCommandEnabled}
                      onCheckedChange={setVoiceCommandEnabled}
                    />
                  </div>
                </div>
              )}

              {castEnabled && (
                <Button
                  variant="outline"
                  className="w-full"
                  onClick={() => {
                    setCastEnabled(false);
                    toast.success("已切回本机播放");
                  }}
                >
                  停止投放，切回本机播放
                </Button>
              )}
            </>
          )}
        </div>
      </DrawerContent>
    </Drawer>
  );
}
