import {
  useEffect,
  useRef,
  useState,
  useCallback,
  type ReactNode,
  type RefObject,
} from "react";
import {
  getDailyRecommendSongs,
  getRecommendPlaylists,
} from "@/lib/netease/netease-api";
import {
  getPersonalizedRecommendSongs,
  getTrackIdentityKey,
} from "@/lib/netease/netease-recommend";
import { Button } from "@/components/ui/button";
import { Loader2 } from "lucide-react";
import { cn } from "@/lib/utils";
import { useNavigate } from "react-router-dom";
import { useMusicStore } from "@/store/music-store";
import { useHistoryStore } from "@/store/history-store";
import { useMarketSession } from "@/store/session/market-session";
import { useNeteaseStore } from "@/store/netease-store";
import { PlaylistGrid } from "./PlaylistGrid";
import { SubTabBar } from "./SubTabBar";
import {
  MarketSubHeader,
  MarketSubTabPanes,
  type MarketSectionProps,
} from "./MarketPaneShell";
import { MusicPlaylistView } from "@/components/MusicPlaylistView";
import { usePlayContextHandler } from "@/hooks/usePlayContextHandler";
import { logger } from "@/lib/logger";
import { usePullToRefresh } from "@/hooks/use-pull-to-refresh";
import { useTabReclick } from "@/hooks/use-tab-reclick";
import { PullRefreshIndicator } from "@/components/PullRefreshIndicator";
import type { MusicTrack } from "@/types/music";

function EmptyState({
  text = "空空如也~",
  action,
}: {
  text?: string;
  action?: React.ReactNode;
}) {
  return (
    <div className="flex flex-col items-center justify-center py-20 text-muted-foreground space-y-4">
      <p className={cn("text-sm", !action && "tracking-widest")}>{text}</p>
      {action}
    </div>
  );
}

function RecommendPullPane({
  scrollRef,
  enabled,
  onRefresh,
  children,
}: {
  scrollRef: RefObject<HTMLDivElement | null>;
  enabled: boolean;
  onRefresh: () => Promise<void>;
  children: ReactNode;
}) {
  const { status: pullStatus, indicatorRef } = usePullToRefresh(scrollRef, {
    enabled,
    onRefresh,
  });

  return (
    <div className="pb-bottom-stack">
      <PullRefreshIndicator indicatorRef={indicatorRef} status={pullStatus} />
      {children}
    </div>
  );
}

/**
 * 发现页「推荐」分类：单曲推荐（每日日推，下拉换一批）+ 歌单推荐（个性化推荐歌单）。
 */
export function RecommendSection({
  isActive = true,
  barId = "recommend",
  onScrollNode,
}: MarketSectionProps = {}) {
  const navigate = useNavigate();
  const cookie = useNeteaseStore((s) => s.cookie);
  const userId = useNeteaseStore((s) => s.user?.userId ?? null);
  const currentTrackId = useMusicStore((s) => s.queue[s.currentIndex]?.id);
  const isPlaying = useMusicStore((s) => s.isPlaying);
  const { mineData, setMineData } = useMarketSession();

  // 单曲推荐：结合本地常听+喜欢+网易听歌记录相似推歌；下拉「换一批」轮换常听种子与私人 FM
  const [dailyTracks, setDailyTracks] = useState<MusicTrack[]>([]);
  const [dailyLoading, setDailyLoading] = useState(false);
  const [dailyError, setDailyError] = useState<string | null>(null);
  const [dailyShuffled, setDailyShuffled] = useState(false);
  const batchIndexRef = useRef(0);
  const shownKeysRef = useRef<Set<string>>(new Set());
  const latestTracksRef = useRef<MusicTrack[]>([]);

  const fetchSongBatch = useCallback(
    async (batchIndex: number) => {
      const { history, playCounts } = useHistoryStore.getState();
      const favorites = useMusicStore.getState().favorites;
      const result = await getPersonalizedRecommendSongs({
        cookie,
        userId,
        history,
        playCounts,
        favorites,
        batchIndex,
        excludeKeys: batchIndex > 0 ? shownKeysRef.current : undefined,
        previousCandidates:
          batchIndex > 0 ? latestTracksRef.current : undefined,
      });

      if (shownKeysRef.current.size > 150) {
        shownKeysRef.current.clear();
      }
      for (const t of result.tracks) {
        shownKeysRef.current.add(getTrackIdentityKey(t));
      }
      latestTracksRef.current = result.tracks;
      return result.tracks;
    },
    [cookie, userId]
  );

  const loadDailySongs = useCallback(async () => {
    setDailyError(null);
    setDailyLoading(true);
    batchIndexRef.current = 0;
    shownKeysRef.current.clear();
    try {
      const tracks = await fetchSongBatch(0);
      setDailyTracks(tracks);
      setDailyShuffled(false);
    } catch (err) {
      logger.error(
        "RecommendSection",
        "Daily recommend songs load failed",
        err
      );
      setDailyError("加载失败，请重试");
    } finally {
      setDailyLoading(false);
    }
  }, [fetchSongBatch]);

  // 换一批：轮换下一批常听种子 + 二跳相似 + 私人 FM。失败时回落到日推缓存
  const shuffleDailySongs = useCallback(async () => {
    setDailyError(null);
    setDailyLoading(true);
    const nextBatch = batchIndexRef.current + 1;
    try {
      const tracks = await fetchSongBatch(nextBatch);
      if (tracks.length === 0) throw new Error("no tracks");
      batchIndexRef.current = nextBatch;
      setDailyTracks(tracks);
      setDailyShuffled(true);
    } catch (err) {
      logger.warn("RecommendSection", "Shuffle recommend songs failed", err);
      try {
        const tracks = await getDailyRecommendSongs(cookie);
        setDailyTracks(tracks);
        setDailyShuffled(false);
      } catch {
        setDailyError("加载失败，请重试");
      }
    } finally {
      setDailyLoading(false);
    }
  }, [cookie, fetchSongBatch]);

  // 歌单推荐：复用 market session 缓存；游客也能拉（resolveRequestCookie 兜底游客 cookie）
  const recommendPlaylists = mineData.recommend;
  const [playlistsLoading, setPlaylistsLoading] = useState(false);
  const [playlistsError, setPlaylistsError] = useState(false);

  const fetchPlaylists = useCallback(
    async (forceRefresh = false) => {
      setPlaylistsError(false);
      setPlaylistsLoading(true);
      try {
        const list = await getRecommendPlaylists(cookie, forceRefresh);
        setMineData({ recommend: list });
      } catch (err) {
        logger.error(
          "RecommendSection",
          "Recommend playlists load failed",
          err
        );
        setPlaylistsError(true);
      } finally {
        setPlaylistsLoading(false);
      }
    },
    [cookie, setMineData]
  );

  useEffect(() => {
    if (dailyTracks.length === 0 && !dailyLoading && !dailyError) {
      loadDailySongs();
    }
    if (!mineData.recommend) fetchPlaylists();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loadDailySongs, fetchPlaylists]);

  const dailyOnPlay = usePlayContextHandler(dailyTracks, "daily-recommend");

  // 并列子 tab：单曲推荐 | 歌单推荐
  const [activeTab, setActiveTab] = useState<"songs" | "playlists">("songs");

  const refreshSongs = useCallback(async () => {
    await shuffleDailySongs();
  }, [shuffleDailySongs]);

  const refreshPlaylists = useCallback(async () => {
    setMineData({ recommend: null });
    await fetchPlaylists(true);
  }, [setMineData, fetchPlaylists]);

  // 发现页「推荐」激活时再次点击底部「发现」tab：在「单曲推荐 / 歌单推荐」间切换（保留各自位置）
  useTabReclick("search", () => {
    if (!isActive) return;
    setActiveTab((prev) => (prev === "songs" ? "playlists" : "songs"));
  });

  // 外层不再统一 p-4：单曲推荐是「无界」列表，要顶到屏幕两边，
  // 内边距交给各自的分区（tab 行 px-5、歌单推荐 px-4）。
  return (
    <MarketSubTabPanes
      barId={barId}
      isPageActive={isActive}
      activeTab={activeTab}
      storagePrefix="scroll-market-subtab:recommend"
      onScrollNode={onScrollNode}
      header={
        /* 并列子 tab 行，固定在顶部并与其它发现页二级标题对齐 */
        <MarketSubHeader>
          <SubTabBar
            tabs={[
              { id: "songs", label: "单曲推荐" },
              { id: "playlists", label: "歌单推荐" },
            ]}
            activeId={activeTab}
            onChange={(id) => setActiveTab(id as "songs" | "playlists")}
          />
        </MarketSubHeader>
      }
      panes={[
        {
          id: "songs",
          render: ({ isTabActive, scrollRef: songsScrollRef }) => (
            <RecommendPullPane
              scrollRef={songsScrollRef}
              enabled={isTabActive}
              onRefresh={refreshSongs}
            >
              <section className="pt-2.5">
                {dailyLoading && dailyTracks.length === 0 ? (
                  <div className="h-60 flex items-center justify-center text-muted-foreground">
                    <Loader2 className="h-6 w-6 animate-spin text-primary" />
                  </div>
                ) : dailyError ? (
                  <EmptyState
                    text={dailyError}
                    action={
                      <Button size="sm" onClick={loadDailySongs}>
                        重试
                      </Button>
                    }
                  />
                ) : (
                  /* 单曲推荐：不要表头（封面 / 标题 / 播放 / 搜索都是多余的），
                     列表直接铺满整宽，每行前面带歌曲封面。
                     externalScrollRef：复用当前子 tab 独立的滚动容器。 */
                  <MusicPlaylistView
                    title={dailyShuffled ? "换一批推荐" : "单曲推荐"}
                    tracks={dailyTracks}
                    onPlay={dailyOnPlay}
                    currentTrackId={currentTrackId}
                    isPlaying={isPlaying}
                    hideHeader
                    showTrackCover
                    noBottomSpacer
                    externalScrollRef={
                      songsScrollRef as RefObject<HTMLElement | null>
                    }
                  />
                )}
              </section>
            </RecommendPullPane>
          ),
        },
        {
          id: "playlists",
          render: ({ isTabActive, scrollRef: playlistsScrollRef }) => (
            <RecommendPullPane
              scrollRef={playlistsScrollRef}
              enabled={isTabActive}
              onRefresh={refreshPlaylists}
            >
              <section className="space-y-4 px-4 pt-4">
                {playlistsLoading && !recommendPlaylists ? (
                  <div className="h-60 flex items-center justify-center text-muted-foreground">
                    <Loader2 className="h-6 w-6 animate-spin text-primary" />
                  </div>
                ) : playlistsError ? (
                  <EmptyState
                    text="加载失败，请重试"
                    action={
                      <Button size="sm" onClick={() => void fetchPlaylists()}>
                        重试
                      </Button>
                    }
                  />
                ) : recommendPlaylists && recommendPlaylists.length > 0 ? (
                  <PlaylistGrid
                    list={recommendPlaylists}
                    onClick={(id) => navigate(`/netease-playlist/${id}`)}
                  />
                ) : (
                  <EmptyState />
                )}
              </section>
            </RecommendPullPane>
          ),
        },
      ]}
    />
  );
}
