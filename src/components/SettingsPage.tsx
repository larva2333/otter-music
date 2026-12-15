"use client";

import { PageLayout } from "./PageLayout";
import { useLocation, useNavigate } from "react-router-dom";
import { ThemeToggle } from "./ThemeToggle";
import { QualitySelect } from "./settings/QualitySelect";
import { CommentSourceSelect } from "./settings/CommentSourceSelect";
import { AggregatedSourceSelect } from "./settings/AggregatedSourceSelect";
import { SyncConfig } from "./settings/SyncConfig";
import { NeteaseLogin } from "./settings/NeteaseLogin";
import { QqMusicLogin } from "./settings/QqMusicLogin";
import { BilibiliLogin } from "./settings/BilibiliLogin";
import { ApiUrlConfig } from "./settings/ApiUrlConfig";
import { useMusicStore } from "@/store/music-store";
import { useShallow } from "zustand/react/shallow";
import { Slider } from "./ui/slider";
import {
  Palette,
  Volume2,
  Wand2,
  Trash2,
  Tag,
  Database,
  Shield,
  Bell,
  Music4,
  ChevronDown,
  Disc3,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { Switch } from "./ui/switch";
import { useAppStore } from "@/store/app-store";
import { DownloadSetting } from "./settings/DownloadSetting";
import { SettingItem } from "./settings/SettingItem";
import { UpdateCheck } from "./settings/UpdateCheck";
import { IssueLogs } from "./settings/IssueLogs";
import { StreamCacheSetting } from "./settings/StreamCacheSetting";
import { AutoMatchSuffixSetting } from "./settings/AutoMatchSuffixSetting";
import { AutoMatchSetting } from "./settings/AutoMatchSetting";
import { FullScreenPlayerSetting } from "./settings/FullScreenPlayerSetting";
import { DataBackup } from "./settings/DataBackup";
import { WebDavBackup } from "./settings/WebDavBackup";
import { LyricStyleSetting } from "./settings/LyricStyleSetting";
import { CarLyricSetting } from "./settings/CarLyricSetting";
import { DesktopLyricSetting } from "./settings/DesktopLyricSetting";
import { FontSizeSetting } from "./settings/FontSizeSetting";
import { XiaoAiSetting } from "./settings/XiaoAiSetting";
import { useState, useRef } from "react";
import { IS_NATIVE } from "@/lib/api/config";
import { usePagerSwipe } from "@/hooks/use-pager-swipe";
import { useRootTabSwipe } from "@/hooks/use-root-tab-swipe";
import { useIsRootTabActive } from "@/hooks/use-root-pager";
import { useTabReclick } from "@/hooks/use-tab-reclick";
import { usePullToRefresh } from "@/hooks/use-pull-to-refresh";
import { PullRefreshIndicator } from "./PullRefreshIndicator";

interface SettingsPageProps {
  onBack?: () => void;
}

function SettingsSection({
  title,
  children,
  defaultOpen = true,
}: {
  title: string;
  children: React.ReactNode;
  defaultOpen?: boolean;
}) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <div data-settings-group={title} className="mb-5">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="flex items-center gap-1 text-sm font-bold text-muted-foreground mb-1.5 px-1 py-0.5"
      >
        <span>{title}</span>
        <ChevronDown
          className={cn(
            "h-3.5 w-3.5 transition-transform duration-200",
            open ? "rotate-0" : "-rotate-90"
          )}
        />
      </button>
      {open && (
        <div className="rounded-xl bg-card/50 border border-border/50 divide-y divide-border/50 overflow-hidden">
          {children}
        </div>
      )}
    </div>
  );
}

export function SettingsPage({ onBack }: SettingsPageProps) {
  const location = useLocation();
  const navigate = useNavigate();
  const [dataBackupOpen, setDataBackupOpen] = useState(false);
  // tab 保活模式下 /settings 切走后仍挂在 DOM 里：只在真正处于设置页且非悬浮歌词深链时
  // 允许冷启动异步完成后的更新弹窗自动补弹，避免在后台 tab 偷跑。
  const isUpdateAutoOpenActive =
    location.pathname === "/settings" &&
    !(location.state as { expandDesktopLyric?: boolean } | null)
      ?.expandDesktopLyric;
  const scrollRef = useRef<HTMLDivElement>(null);
  const pageRef = useRef<HTMLDivElement>(null);
  const isPageActive = useIsRootTabActive("settings");

  const { status: pullStatus, indicatorRef } = usePullToRefresh(scrollRef, {
    enabled: isPageActive,
    onRefresh: () => useAppStore.getState().checkUpdate(false),
  });

  // 设置是链尾：右滑联动根轨道回歌单最后一个 type，左滑无下一页不跟手。
  usePagerSwipe(
    { viewportRef: pageRef, stageRef: pageRef },
    {
      count: 1,
      index: 0,
      onChange: () => {},
      onEdge: useRootTabSwipe("settings"),
      rootTab: "settings",
      isPageActive,
    }
  );

  // 再次点击底部「设置」tab：依次滚到下一个分组，最后一组之后再点回到顶部
  useTabReclick("settings", () => {
    const container = scrollRef.current;
    if (!container) return;
    const groups = Array.from(
      container.querySelectorAll<HTMLElement>("[data-settings-group]")
    );
    if (groups.length === 0) return;
    // 分组相对容器的顶部偏移；最后几组滚不到顶（容器见底），
    // 用 maxScroll 夹一下，否则「关于系统」这组永远判不得到达
    const maxScroll = container.scrollHeight - container.clientHeight;
    const tops = groups.map((g) =>
      Math.min(g.offsetTop - container.offsetTop - 8, maxScroll)
    );
    // 当前所处分组：最后一个已滚过的；下一个就是目标
    let current = 0;
    for (let i = 0; i < tops.length; i++) {
      if (tops[i] <= container.scrollTop + 20) current = i;
    }
    const next = current + 1;
    container.scrollTo({
      top: next >= tops.length ? 0 : tops[next],
      behavior: "smooth",
    });
  });
  const {
    enableUpdateNotify,
    setEnableUpdateNotify,
    allowSimultaneousPlayback,
    setAllowSimultaneousPlayback,
    nowPlayingCoverAction,
    setNowPlayingCoverAction,
  } = useAppStore();
  const {
    volume,
    setVolume,
    enableProxyFallback,
    setEnableProxyFallback,
    bilibiliKeepOriginalMeta,
    setBilibiliKeepOriginalMeta,
    showSourceBadge,
    setShowSourceBadge,
    showBarBackground,
    setShowBarBackground,
    lightThemeLightBackground,
    setLightThemeLightBackground,
  } = useMusicStore(
    useShallow((state) => ({
      volume: state.volume,
      setVolume: state.setVolume,
      enableProxyFallback: state.enableProxyFallback,
      setEnableProxyFallback: state.setEnableProxyFallback,
      bilibiliKeepOriginalMeta: state.bilibiliKeepOriginalMeta,
      setBilibiliKeepOriginalMeta: state.setBilibiliKeepOriginalMeta,
      showSourceBadge: state.showSourceBadge,
      setShowSourceBadge: state.setShowSourceBadge,
      showBarBackground: state.showBarBackground,
      setShowBarBackground: state.setShowBarBackground,
      lightThemeLightBackground: state.lightThemeLightBackground,
      setLightThemeLightBackground: state.setLightThemeLightBackground,
    }))
  );

  return (
    <PageLayout ref={pageRef} title="系统设置" onBack={onBack} showBack={false}>
      <div
        ref={scrollRef}
        data-page-scroll=""
        className="flex-1 min-h-0 p-4 pb-bottom-stack overflow-y-auto overscroll-none [overflow-anchor:none]"
      >
        <PullRefreshIndicator
          indicatorRef={indicatorRef}
          status={pullStatus}
          pullText="下拉检查更新"
          releaseText="释放检查更新"
          refreshingText="正在检查更新..."
        />
        <SettingsSection title="常用设置">
          <AggregatedSourceSelect />
          <SettingItem
            icon={Volume2}
            title="音量调节"
            action={
              <div className="flex items-center gap-3">
                <span className="text-sm text-muted-foreground w-10 text-right">
                  {Math.round(volume * 100)}%
                </span>
                <Slider
                  value={[volume * 100]}
                  onValueChange={([value]) => setVolume(value / 100)}
                  min={0}
                  max={100}
                  step={1}
                  className="w-32"
                />
              </div>
            }
          />
          <QualitySelect />
          <CommentSourceSelect />
          {IS_NATIVE && (
            <SettingItem
              icon={Music4}
              title="与其他应用同时播放"
              action={
                <Switch
                  checked={allowSimultaneousPlayback}
                  onCheckedChange={setAllowSimultaneousPlayback}
                />
              }
            />
          )}
          <DownloadSetting />
          <XiaoAiSetting />
        </SettingsSection>

        <SettingsSection title="界面设置">
          <SettingItem
            icon={Palette}
            title="主题切换"
            action={<ThemeToggle />}
          />
          <FontSizeSetting />
          <SettingItem
            icon={Tag}
            title="显示音源标签"
            subtitle="在歌曲列表中始终显示音源平台标签"
            action={
              <Switch
                checked={showSourceBadge}
                onCheckedChange={setShowSourceBadge}
              />
            }
          />
          <SettingItem
            icon={Music4}
            title="播放条显示背景"
            subtitle="播放条使用封面取色渐变背景，关闭则显示卡片底色"
            action={
              <Switch
                checked={showBarBackground}
                onCheckedChange={setShowBarBackground}
              />
            }
          />
          <SettingItem
            icon={Palette}
            title="浅色主题显示浅色背景"
            subtitle="浅色主题下播放条与播放页使用浅色封面背景，关闭则使用深色"
            action={
              <Switch
                checked={lightThemeLightBackground}
                onCheckedChange={setLightThemeLightBackground}
              />
            }
          />
          <SettingItem
            icon={Disc3}
            title="播放条封面点击"
            subtitle="点击底部播放条左侧专辑封面时的操作"
            action={
              <div className="flex rounded-lg bg-muted p-0.5 shrink-0">
                {(
                  [
                    { value: "toggle-play", label: "播放/暂停" },
                    { value: "open-player", label: "进入播放器" },
                  ] as const
                ).map(({ value, label }) => (
                  <button
                    key={value}
                    type="button"
                    onClick={() => setNowPlayingCoverAction(value)}
                    className={cn(
                      "rounded-md px-2.5 py-1 text-xs transition-all",
                      nowPlayingCoverAction === value
                        ? "bg-background text-foreground shadow-sm"
                        : "text-muted-foreground hover:text-foreground"
                    )}
                  >
                    {label}
                  </button>
                ))}
              </div>
            }
          />
          <FullScreenPlayerSetting />
          <LyricStyleSetting />
          <CarLyricSetting />
          <DesktopLyricSetting />
        </SettingsSection>

        <SettingsSection title="账号数据">
          <NeteaseLogin />
          <QqMusicLogin />
          <BilibiliLogin />
          <SyncConfig />
          <StreamCacheSetting />
          <SettingItem
            icon={Database}
            title="数据备份"
            subtitle="管理本地自动备份与恢复数据"
            onClick={() => setDataBackupOpen(true)}
            showChevron
          />
          <SettingItem
            icon={Trash2}
            title="回收站"
            subtitle="恢复误删的歌曲和歌单"
            onClick={() => navigate("/settings/trash")}
            showChevron
          />
        </SettingsSection>

        <SettingsSection title="B站设置">
          <SettingItem
            icon={Wand2}
            title="换源保留原信息"
            subtitle="自动换源到B站时保留原标题和歌手"
            action={
              <Switch
                checked={bilibiliKeepOriginalMeta}
                onCheckedChange={setBilibiliKeepOriginalMeta}
              />
            }
          />
          <AutoMatchSuffixSetting />
        </SettingsSection>

        <SettingsSection title="高级设置">
          <ApiUrlConfig />
          <SettingItem
            icon={Shield}
            title="代理回退"
            subtitle="自动切换代理线路（但容易卡顿）"
            action={
              <Switch
                checked={enableProxyFallback}
                onCheckedChange={setEnableProxyFallback}
              />
            }
          />
          <AutoMatchSetting />
          <WebDavBackup />
        </SettingsSection>

        <SettingsSection title="关于系统">
          <SettingItem
            icon={Bell}
            title="更新提醒"
            subtitle="启动时自动检查新版本"
            action={
              <Switch
                checked={enableUpdateNotify}
                onCheckedChange={setEnableUpdateNotify}
              />
            }
          />
          <UpdateCheck isActive={isUpdateAutoOpenActive} />
          <IssueLogs />
        </SettingsSection>
      </div>
      <DataBackup open={dataBackupOpen} onOpenChange={setDataBackupOpen} />
    </PageLayout>
  );
}
