"use client";

import {
  useState,
  useEffect,
  useMemo,
  useCallback,
  useRef,
  useDeferredValue,
} from "react";
import {
  RefreshCw,
  Music,
  HardDrive,
  HardDriveDownload,
  FolderX,
  Plus,
  Trash2,
  ChevronDown,
} from "lucide-react";
import {
  Drawer,
  DrawerContent,
  DrawerHeader,
  DrawerTitle,
} from "@/components/ui/drawer";
import { LocalMusicPlugin, LocalMusicFile } from "@/plugins/local-music";
import { MusicTrack } from "@/types/music";
import { simplifyLocalFilesText } from "@/lib/utils/simplify-local-files";
import { normalizeLocalMusicFiles } from "@/lib/utils/local-track-meta";
import { MusicPlaylistView } from "./MusicPlaylistView";
import { cn } from "@/lib/utils";
import { PageLayout } from "./PageLayout";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import toast from "react-hot-toast";
import { buildLocalAndDownloadedTracks } from "@/lib/utils/local-artist-playlists";
import {
  AUDIO_EXTENSIONS,
  DEFAULT_SCAN_FILTER,
  filterScannedFiles,
  SIZE_OPTIONS,
  type AudioExtension,
  type ScanFilter,
} from "@/lib/utils/local-audio-filter";
import { useMusicStore } from "@/store/music-store";
import { useDownloadStore } from "@/store/download-store";
import { useShallow } from "zustand/react/shallow";
import { getPlayAllStartIndex } from "@/hooks/usePlayHelper";
import {
  useLocalMusicStore,
  whenLocalMusicHydrated,
} from "@/store/local-music-store";
import { LocalMusicPermissionDialog } from "./LocalMusicPermissionDialog";
import { logger } from "@/lib/logger";

function mergeLocalMusicFiles(
  oldFiles: LocalMusicFile[],
  newFiles: LocalMusicFile[]
): LocalMusicFile[] {
  const oldMap = new Map(oldFiles.map((f) => [f.localPath, f]));
  return newFiles.map((newFile) => {
    const oldFile = oldMap.get(newFile.localPath);
    if (!oldFile) return newFile;
    return {
      ...oldFile,
      ...newFile,
      name: newFile.name || oldFile.name,
      artist: newFile.artist || oldFile.artist,
      album: newFile.album || oldFile.album,
      duration: newFile.duration || oldFile.duration,
      fileSize: newFile.fileSize || oldFile.fileSize,
      modifiedTime: newFile.modifiedTime || oldFile.modifiedTime,
    };
  });
}

interface LocalMusicPageProps {
  onBack?: () => void;
  onPlay: (track: MusicTrack, list: MusicTrack[], contextId?: string) => void;
  currentTrackId?: string;
  isPlaying: boolean;
  /** embedded：嵌在「歌单」页的 type 里，不带 PageLayout 头部 */
  embedded?: boolean;
  /** 所在页面/Tab 是否处于激活态 */
  active?: boolean;
}

export function LocalMusicPage({
  onBack,
  onPlay,
  currentTrackId,
  isPlaying,
  embedded,
  active,
}: LocalMusicPageProps) {
  /* --- 状态 --- */
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showPermissionDialog, setShowPermissionDialog] = useState(false);

  // 删除状态（统一为数组，单删/批删复用）
  const [deleteTargets, setDeleteTargets] = useState<MusicTrack[]>([]);
  const [deleteLocalFile, setDeleteLocalFile] = useState(false);
  const singleDeleteTarget =
    deleteTargets.length === 1 ? deleteTargets[0] : null;

  // 扫描与排除目录状态
  const [scanDrawerOpen, setScanDrawerOpen] = useState(false);
  const [scanFilter, setScanFilter] = useState<ScanFilter>(DEFAULT_SCAN_FILTER);
  const [excludedFolders, setExcludedFolders] = useState<string[]>([]);
  const [excludedExpanded, setExcludedExpanded] = useState(false);
  const [pickingFolder, setPickingFolder] = useState(false);
  const [excludedLoading, setExcludedLoading] = useState(false);

  /* --- Store --- */
  const { queue, currentIndex, skipToNext, isShuffle } = useMusicStore(
    useShallow((state) => ({
      queue: state.queue,
      currentIndex: state.currentIndex,
      skipToNext: state.skipToNext,
      isShuffle: state.isShuffle,
    }))
  );
  const { files, setFiles, updateFiles, setScanning, scanType } =
    useLocalMusicStore();
  // 各平台下载到本地的曲目（和本地文件一起在这里展示）
  const { downloadRecords, removeDownloadRecord } = useDownloadStore(
    useShallow((state) => ({
      downloadRecords: state.records,
      removeDownloadRecord: state.removeRecord,
    }))
  );

  /* --- 扫描逻辑 --- */
  const performScan = useCallback(
    async (type: "quick" | "full") => {
      setIsLoading(true);
      setError(null);
      setScanning(true, type);

      try {
        const result =
          type === "quick"
            ? await LocalMusicPlugin.scanLocalMusic()
            : await LocalMusicPlugin.scanAllStorage();

        if (result.success) {
          // 全盘扫描按弹窗里选的类型/大小过滤；快速扫描（含冷启动自动扫）不受影响
          const scanned =
            type === "full"
              ? filterScannedFiles(result.files, scanFilter)
              : result.files;
          const merged =
            type === "full" ? mergeLocalMusicFiles(files, scanned) : scanned;
          // 显示层繁转简：只改列表里的文字，不动文件
          const simplified = await simplifyLocalFilesText(
            normalizeLocalMusicFiles(merged)
          );
          setFiles(simplified);
          return simplified.length;
        }

        if (result.needManageStorage) {
          setShowPermissionDialog(true);
          throw new Error(result.error || "需要授予存储权限");
        }
        throw new Error(result.error || "扫描失败");
      } catch (err: any) {
        const message = err.message || String(err);
        setError(message);
        throw err;
      } finally {
        setIsLoading(false);
        setScanning(false);
      }
    },
    [files, setFiles, setScanning, scanFilter]
  );

  const initRef = useRef(false);
  useEffect(() => {
    // 只在首次挂载时决定要不要自动扫描；后续列表被清空/替换不应再触发
    if (initRef.current) return;
    initRef.current = true;
    let cancelled = false;
    // 延迟到切页动画/首帧交互之后再触发异步水合与扫描检查，避免抢占主线程让其他页面点不动
    const timer = window.setTimeout(() => {
      whenLocalMusicHydrated(1500).then(() => {
        if (cancelled) return;
        if (useLocalMusicStore.getState().files.length > 0) return;
        performScan("quick").catch((err) => {
          logger.error(
            "LocalMusicPage",
            "Initial local music scan failed",
            err
          );
        });
      });
    }, 250);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [performScan]);

  // 列表里的曲名/歌手/专辑统一按简体显示，放到异步宏任务中执行避免阻塞切页点击
  const simplifyingRef = useRef(false);
  useEffect(() => {
    if (simplifyingRef.current || files.length === 0) return;
    let cancelled = false;
    const timer = window.setTimeout(() => {
      if (cancelled || simplifyingRef.current) return;
      simplifyingRef.current = true;
      simplifyLocalFilesText(normalizeLocalMusicFiles(files))
        .then((simplified) => {
          if (!cancelled && simplified !== files) setFiles(simplified);
        })
        .catch((err) => {
          logger.error("LocalMusicPage", "Simplify local list failed", err);
        })
        .finally(() => {
          simplifyingRef.current = false;
        });
    }, 150);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [files, setFiles]);

  const handleScan = (type: "quick" | "full") => {
    if (isLoading) return;
    toast.promise(performScan(type), {
      loading: type === "full" ? "全盘扫描中..." : "正在扫描本地音乐...",
      success: (count) =>
        count === 0 ? "未找到本地音乐" : `找到 ${count} 首本地音乐`,
      error: (err) => err.message,
    });
  };

  /* --- 删除逻辑 --- */
  const removeLocalTrack = useCallback(
    async (track: MusicTrack, shouldDeleteFile: boolean) => {
      // 下载曲目：只删下载记录，不动本地文件扫描结果
      if (track.source !== "local") {
        const key = `${track.source}:${track.id}`;
        await removeDownloadRecord(key);
        if (queue[currentIndex]?.id === track.id) skipToNext();
        return;
      }
      if (!track.url_id) throw new Error("缺少文件路径");
      try {
        if (shouldDeleteFile) {
          const result = await LocalMusicPlugin.deleteLocalMusic({
            localPath: track.url_id,
          });
          if (!result.success) throw new Error(result.error || "删除失败");
        }
        updateFiles((prev) => prev.filter((f) => f.localPath !== track.url_id));
        if (queue[currentIndex]?.id === track.id) skipToNext();
      } catch (error) {
        logger.error("LocalMusicPage", "Delete local track failed", error, {
          trackId: track.id,
          localPath: track.url_id,
        });
        throw error;
      }
    },
    [currentIndex, queue, skipToNext, updateFiles, removeDownloadRecord]
  );

  const resetDeleteState = () => {
    setDeleteTargets([]);
    setDeleteLocalFile(false);
  };

  const confirmDeleteTracks = async () => {
    if (!deleteTargets.length) return;
    const promise = Promise.all(
      deleteTargets.map((t) => removeLocalTrack(t, deleteLocalFile))
    ).then(resetDeleteState);

    toast.promise(promise, {
      loading: deleteLocalFile ? "正在删除文件..." : "正在移除...",
      success: deleteLocalFile ? "已删除文件" : "已从列表移除",
      error: (err) => err.message,
    });
    await promise;
  };

  /* --- 排除目录逻辑 --- */
  const loadExcludedFolders = useCallback(async () => {
    setExcludedLoading(true);
    try {
      const result = await LocalMusicPlugin.getExcludedFolders();
      if (result.success) setExcludedFolders(result.folders);
    } catch (err) {
      logger.warn("LocalMusicPage", "加载排除目录失败", { err });
    } finally {
      setExcludedLoading(false);
    }
  }, []);

  useEffect(() => {
    if (scanDrawerOpen) loadExcludedFolders();
  }, [scanDrawerOpen, loadExcludedFolders]);

  const handlePickExcluded = useCallback(async () => {
    setPickingFolder(true);
    try {
      const result = await LocalMusicPlugin.pickExcludedDirectory();
      if (result.success && result.path) await loadExcludedFolders();
    } catch (err) {
      logger.warn("LocalMusicPage", "选择排除目录失败", { err });
    } finally {
      setPickingFolder(false);
    }
  }, [loadExcludedFolders]);

  const handleRemoveExcluded = useCallback(async (folder: string) => {
    try {
      await LocalMusicPlugin.removeExcludedFolder({ folder });
      setExcludedFolders((prev) => prev.filter((f) => f !== folder));
    } catch (err) {
      logger.warn("LocalMusicPage", "移除排除目录失败", { err, folder });
    }
  }, []);

  /* --- 数据转换与播放 --- */
  const deferredFiles = useDeferredValue(files);
  const deferredRecords = useDeferredValue(downloadRecords);
  const tracks = useMemo(
    () => buildLocalAndDownloadedTracks(deferredFiles, deferredRecords),
    [deferredFiles, deferredRecords]
  );

  const handlePlay = (track: MusicTrack | null, index?: number) => {
    const targetTrack =
      track ||
      (index !== undefined
        ? tracks[index]
        : tracks[getPlayAllStartIndex(tracks.length, isShuffle)]);
    if (targetTrack) onPlay(targetTrack, tracks, "local");
  };

  /* --- 渲染部分 --- */
  const isEmpty = tracks.length === 0;

  const localActions = (
    <Button
      variant="secondary"
      size="icon"
      onClick={() => setScanDrawerOpen(true)}
      disabled={isLoading}
      aria-label="全盘扫描"
      title="全盘扫描"
      className="h-8 w-8 rounded-full shrink-0"
    >
      <HardDrive className="h-4 w-4" />
    </Button>
  );

  const body = (
    <>
      {/* 状态视图与内容视图 */}
      {isLoading && isEmpty ? (
        <div className="flex-1 flex flex-col items-center justify-center gap-4">
          <RefreshCw className="h-10 w-10 text-primary/80 animate-spin" />
          <p className="text-foreground text-sm font-medium">
            {scanType === "full" ? "正在全盘扫描..." : "正在扫描本地音乐..."}
          </p>
        </div>
      ) : error && isEmpty ? (
        <div className="flex-1 flex flex-col items-center justify-center text-center px-6">
          <Music className="h-14 w-14 text-muted-foreground/30 mb-4" />
          <p className="text-sm mb-2">{error}</p>
          <button
            onClick={() => handleScan("quick")}
            className="px-4 py-2 bg-primary text-white rounded-lg"
          >
            重试
          </button>
        </div>
      ) : (
        <MusicPlaylistView
          title="本地音乐"
          compactHeader={embedded}
          active={active}
          showReplaceSource={false}
          showInlineCover
          incrementalBatch={40}
          tracks={tracks}
          onExternalReorder={(newOrder) => {
            // 本地音乐列表 = 本地文件 + 下载记录混排。拖拽后的 newOrder 里
            // 只有 source=local 的项能映射回 LocalMusicFile（url_id = localPath），
            // 下载记录没有对应文件，按原顺序留在末尾。
            const byPath = new Map(files.map((f) => [f.localPath, f]));
            const reorderedFiles: typeof files = [];
            const leftovers: typeof files = [];
            for (const track of newOrder) {
              if (track.source === "local") {
                const file = byPath.get(track.url_id || track.pic_id || "");
                if (file) {
                  reorderedFiles.push(file);
                  byPath.delete(file.localPath);
                }
              }
            }
            byPath.forEach((f) => leftovers.push(f));
            updateFiles(() => [...reorderedFiles, ...leftovers]);
          }}
          icon={<HardDriveDownload className="h-8 w-8 text-primary/80" />}
          onPlay={handlePlay}
          currentTrackId={currentTrackId}
          isPlaying={isPlaying}
          onRemove={(track) => setDeleteTargets([track])}
          onBatchRemove={setDeleteTargets}
          removeLabel="删除"
          confirmRemove={false}
          // 全盘扫描与按歌手建单放在播放按钮旁
          action={localActions}
        />
      )}

      {/* 弹窗及抽屉 */}
      <LocalMusicPermissionDialog
        open={showPermissionDialog}
        onOpenChange={setShowPermissionDialog}
      />

      <Dialog
        open={deleteTargets.length > 0}
        onOpenChange={(open) => !open && resetDeleteState()}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {singleDeleteTarget
                ? `删除《${singleDeleteTarget.name}》`
                : `删除选中的 ${deleteTargets.length} 首歌曲`}
            </DialogTitle>
            <DialogDescription>
              {deleteLocalFile
                ? "将从手机上删除音频文件，无法恢复；正在播放的歌曲会跳到下一首。"
                : "仅从当前列表移除，不会动手机上的文件，重新扫描后会再次出现。"}
            </DialogDescription>
          </DialogHeader>
          {/* 整行可点：16px 的勾选框在手机上很难点中，点文字也要能勾上 */}
          <div
            data-testid="delete-local-file-row"
            role="checkbox"
            aria-checked={deleteLocalFile}
            aria-label="删除本地文件"
            tabIndex={0}
            onClick={() => setDeleteLocalFile((v) => !v)}
            onKeyDown={(e) => {
              if (e.key === " " || e.key === "Enter") {
                e.preventDefault();
                setDeleteLocalFile((v) => !v);
              }
            }}
            className="flex items-center gap-2.5 min-h-11 -mx-2 px-2 rounded-md cursor-pointer select-none active:bg-muted/50"
          >
            <Checkbox
              data-testid="delete-local-file"
              className="size-5"
              checked={deleteLocalFile}
              onClick={(e) => e.stopPropagation()}
              onCheckedChange={(checked) =>
                setDeleteLocalFile(checked === true)
              }
            />
            <span className="text-sm">删除本地文件</span>
          </div>
          <DialogFooter>
            <Button variant="ghost" onClick={resetDeleteState}>
              取消
            </Button>
            <Button
              variant="destructive"
              data-testid="confirm-local-delete"
              onClick={confirmDeleteTracks}
            >
              {deleteLocalFile
                ? deleteTargets.length > 1
                  ? `删除 ${deleteTargets.length} 个文件`
                  : "删除文件"
                : "从列表移除"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Drawer open={scanDrawerOpen} onOpenChange={setScanDrawerOpen}>
        <DrawerContent className="outline-none">
          <DrawerHeader className="px-5 pt-6 pb-2">
            <DrawerTitle className="text-lg font-semibold text-center">
              全盘扫描
            </DrawerTitle>
          </DrawerHeader>
          <div className="px-5 py-4 space-y-4">
            <ExcludedFoldersSection
              folders={excludedFolders}
              loading={excludedLoading}
              picking={pickingFolder}
              isExpanded={excludedExpanded}
              onToggleExpand={() => setExcludedExpanded((v) => !v)}
              onPick={handlePickExcluded}
              onRemove={handleRemoveExcluded}
            />
            {/* 类型 / 大小过滤：只作用于本次全盘扫描 */}
            <div className="space-y-3">
              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <p className="text-xs text-muted-foreground">
                    格式（可多选）
                  </p>
                  <button
                    type="button"
                    data-testid="scan-ext-all"
                    onClick={() =>
                      setScanFilter((f) => ({
                        ...f,
                        extensions:
                          f.extensions.size === AUDIO_EXTENSIONS.length
                            ? new Set()
                            : new Set<AudioExtension>(AUDIO_EXTENSIONS),
                      }))
                    }
                    className="text-xs text-primary"
                  >
                    {scanFilter.extensions.size === AUDIO_EXTENSIONS.length
                      ? "全部取消"
                      : "全选"}
                  </button>
                </div>
                <div className="flex flex-wrap gap-2">
                  {AUDIO_EXTENSIONS.map((ext) => {
                    const active = scanFilter.extensions.has(ext);
                    return (
                      <button
                        key={ext}
                        type="button"
                        data-testid={`scan-ext-${ext}`}
                        onClick={() =>
                          setScanFilter((f) => {
                            const next = new Set(f.extensions);
                            next.has(ext) ? next.delete(ext) : next.add(ext);
                            return { ...f, extensions: next };
                          })
                        }
                        className={cn(
                          "px-3 h-8 rounded-full text-xs transition-colors",
                          active
                            ? "bg-primary text-primary-foreground"
                            : "bg-muted text-muted-foreground hover:text-foreground"
                        )}
                      >
                        {ext.toUpperCase()}
                      </button>
                    );
                  })}
                </div>
              </div>
              <div>
                <p className="text-xs text-muted-foreground mb-1.5">文件大小</p>
                <div className="flex flex-wrap gap-2">
                  {SIZE_OPTIONS.map((opt) => (
                    <button
                      key={opt.value}
                      type="button"
                      data-testid={`scan-size-${opt.value}`}
                      onClick={() =>
                        setScanFilter((f) => ({ ...f, minSize: opt.value }))
                      }
                      className={cn(
                        "px-3 h-8 rounded-full text-xs transition-colors",
                        scanFilter.minSize === opt.value
                          ? "bg-primary text-primary-foreground"
                          : "bg-muted text-muted-foreground hover:text-foreground"
                      )}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>
            </div>
            <button
              type="button"
              data-testid="confirm-full-scan"
              onClick={() => {
                setScanDrawerOpen(false);
                handleScan("full");
              }}
              disabled={isLoading}
              className="w-full h-10 text-sm font-medium bg-primary text-primary-foreground hover:bg-primary/90 rounded-md transition-colors disabled:opacity-50 flex items-center justify-center gap-2"
            >
              <HardDrive className="h-4 w-4" />
              {isLoading ? "扫描中..." : "开始扫描"}
            </button>
          </div>
          <div className="h-6" />
        </DrawerContent>
      </Drawer>

      {/* 扫描遮罩：列表已有内容时也要盖住整页。扫描是「一次性 setFiles」，
          没有遮罩的话结果会在任意时刻突然替换列表，视觉上像页面自己跳了一下。 */}
      {isLoading && !isEmpty && (
        <div
          data-testid="scan-overlay"
          aria-busy="true"
          className="fixed inset-0 z-40 flex flex-col items-center justify-center gap-4 bg-background/80 backdrop-blur-sm"
        >
          <RefreshCw className="h-10 w-10 text-primary/80 animate-spin" />
          <p className="text-sm font-medium text-foreground">
            {scanType === "full" ? "正在全盘扫描..." : "正在扫描本地音乐..."}
          </p>
          <p className="text-xs text-muted-foreground">
            请保持应用在前台，扫描完成后会自动更新列表
          </p>
        </div>
      )}
    </>
  );

  if (embedded) return body;

  return (
    <PageLayout title="本地音乐" onBack={onBack}>
      {body}
    </PageLayout>
  );
}

/* --- 排除目录子组件保持原样但结构紧凑 --- */
interface ExcludedFoldersSectionProps {
  folders: string[];
  loading: boolean;
  picking: boolean;
  isExpanded: boolean;
  onToggleExpand: () => void;
  onPick: () => void;
  onRemove: (folder: string) => void;
}

function ExcludedFoldersSection({
  folders,
  loading,
  picking,
  isExpanded,
  onToggleExpand,
  onPick,
  onRemove,
}: ExcludedFoldersSectionProps) {
  const count = folders.length;
  return (
    <div className="rounded-lg border border-border/50 bg-card/40">
      <button
        type="button"
        onClick={onToggleExpand}
        className="w-full flex items-center gap-2 px-3 py-2.5 text-left"
      >
        <div className="h-7 w-7 rounded-md bg-primary/10 flex items-center justify-center shrink-0 flex-[0_0_28px] min-w-7 min-h-7">
          <div className="h-3.5 w-3.5 shrink-0 flex-[0_0_14px] min-w-3.5 min-h-3.5">
            <FolderX className="h-full w-full text-primary" />
          </div>
        </div>
        <div className="flex flex-col min-w-0 flex-1">
          <span className="text-sm text-foreground">排除目录</span>
          <span className="text-xs text-muted-foreground truncate">
            {count > 0 ? `已排除 ${count} 个目录` : "使用默认通话录音黑名单"}
          </span>
        </div>
        <ChevronDown
          className={cn(
            "h-4 w-4 text-muted-foreground transition-transform duration-200",
            isExpanded && "rotate-180"
          )}
        />
      </button>

      <div
        className={cn(
          "grid transition-all duration-200 ease-in-out",
          isExpanded
            ? "grid-rows-[1fr] opacity-100"
            : "grid-rows-[0fr] opacity-0"
        )}
      >
        <div className="overflow-hidden">
          <div className="px-3 pb-3 pt-1 space-y-3 border-t border-border/40">
            <button
              type="button"
              data-testid="excluded-folder-pick"
              onClick={onPick}
              disabled={picking || loading}
              className="w-full h-8 text-xs bg-primary/10 hover:bg-primary/20 text-primary rounded-md transition-colors disabled:opacity-50 flex items-center justify-center gap-1.5"
            >
              <Plus className="h-3.5 w-3.5" />
              {picking ? "选择中..." : "选择目录"}
            </button>
            <div
              data-testid="excluded-folder-list"
              className="space-y-1.5 max-h-56 overflow-y-auto"
            >
              {count === 0 && !loading && (
                <div className="text-xs text-muted-foreground text-center py-3">
                  暂无自定义排除目录
                </div>
              )}
              {folders.map((folder) => (
                <div
                  key={folder}
                  className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-md bg-muted/40 border border-border/40"
                >
                  <span className="text-xs truncate flex-1" title={folder}>
                    {folder}
                  </span>
                  <button
                    type="button"
                    data-testid="excluded-folder-remove"
                    onClick={() => onRemove(folder)}
                    className="p-1 text-muted-foreground hover:text-foreground shrink-0"
                    title="移除"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
