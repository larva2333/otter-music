import { cn } from "@/lib/utils";
import { useNavigate } from "react-router-dom";
import { useMusicStore } from "@/store/music-store";
import { useMarketSession } from "@/store/session/market-session";
import { useTabReclick } from "@/hooks/use-tab-reclick";
import { SubTabBar } from "./SubTabBar";
import {
  MarketSubHeader,
  MarketSubTabPanes,
  type MarketSectionProps,
} from "./MarketPaneShell";
import {
  BILLBOARD_CHARTS,
  BILLBOARD_GROUPS,
} from "@/lib/billboard/billboard-charts";
import { BillboardEntryGrid } from "./BillboardEntryGrid";
import { BillboardHistoryDrawer } from "./BillboardHistoryDrawer";

const SUB_TAB_HEIGHT = "h-8";

export function BillboardSection({
  isActive = true,
  barId = "Billboard",
  onScrollNode,
  hideTitle = false,
}: MarketSectionProps & {
  /** 从「歌单广场」筛选切入时外层已有筛选标题行，隐藏重复的 Billboard 标题 */
  hideTitle?: boolean;
} = {}) {
  const navigate = useNavigate();
  const billboardGroup = useMusicStore((s) => s.lastBillboardGroup);
  const setBillboardGroup = useMusicStore((s) => s.setLastBillboardGroup);
  const billboardDate = useMarketSession((s) => s.billboardDate);

  // 发现页「Billboard」激活时再次点击底部「发现」tab：循环切换子榜单分组（保留各子 tab 位置）
  useTabReclick("search", () => {
    if (!isActive) return;
    const idx = BILLBOARD_GROUPS.findIndex((g) => g.id === billboardGroup);
    const nextGroup = BILLBOARD_GROUPS[(idx + 1) % BILLBOARD_GROUPS.length];
    if (nextGroup) setBillboardGroup(nextGroup.id);
  });

  const header = (
    <div
      data-tap-top=""
      className={cn(
        "relative shrink-0 bg-background/95 shadow-sm",
        hideTitle ? "z-[5]" : "z-10"
      )}
    >
      {!hideTitle && (
        <MarketSubHeader className="shadow-none bg-transparent border-border/40">
          <h2 className="text-base font-bold text-foreground tracking-wide truncate">
            Billboard 榜单
          </h2>
        </MarketSubHeader>
      )}
      <div className="flex items-center gap-6 px-5 py-3 border-b border-border/30">
        <div className={cn("flex items-center flex-1 min-w-0", SUB_TAB_HEIGHT)}>
          <SubTabBar
            tabs={BILLBOARD_GROUPS.map((g) => ({ id: g.id, label: g.name }))}
            activeId={billboardGroup}
            onChange={(id) =>
              setBillboardGroup(id as (typeof BILLBOARD_GROUPS)[number]["id"])
            }
          />
        </div>
        <div className="ml-auto shrink-0">
          <BillboardHistoryDrawer />
        </div>
      </div>
    </div>
  );

  return (
    <MarketSubTabPanes
      header={header}
      barId={barId}
      isPageActive={isActive}
      activeTab={billboardGroup}
      storagePrefix="scroll-market-subtab:billboard"
      onScrollNode={onScrollNode}
      panes={[
        {
          id: "songs",
          render: () => (
            <div className="px-4 pt-4 pb-bottom-stack">
              <div className="grid grid-cols-4 sm:grid-cols-4 md:grid-cols-5 lg:grid-cols-6 xl:grid-cols-7 gap-x-3 gap-y-4">
                {BILLBOARD_CHARTS.filter((c) => c.group === "songs").map(
                  (chart) => (
                    <div
                      key={chart.id}
                      className="group flex flex-col gap-2.5 transition-all hover:translate-y-[-4px] cursor-pointer"
                      onClick={() =>
                        navigate(
                          `/billboard/${chart.id}${billboardDate ? `?date=${billboardDate}` : ""}`
                        )
                      }
                    >
                      <div
                        className="relative aspect-square rounded-md overflow-hidden shadow-md ring-1 ring-black/5 hover:shadow-xl transition-shadow"
                        style={{
                          backgroundImage: `linear-gradient(135deg, ${chart.colors[0]}, ${chart.colors[1]})`,
                        }}
                      >
                        <div className="absolute inset-0 flex flex-col items-center justify-center text-center px-2">
                          <span className="text-white/60 font-black tracking-widest leading-none text-2xs uppercase">
                            Billboard
                          </span>
                          <span className="text-white font-black tracking-tight leading-tight mt-1.5 text-sm line-clamp-2">
                            {chart.name}
                          </span>
                        </div>
                      </div>
                      <div className="px-0.5">
                        <h3 className="text-sm font-medium leading-snug line-clamp-2 text-foreground/80 group-hover:text-primary transition-colors">
                          Billboard {chart.name}
                        </h3>
                      </div>
                    </div>
                  )
                )}
              </div>
            </div>
          ),
        },
        {
          id: "albums",
          render: () => (
            <div className="px-4 pt-4 pb-bottom-stack">
              <BillboardEntryGrid
                chartId="billboard-200"
                group="albums"
                date={billboardDate}
              />
            </div>
          ),
        },
        {
          id: "artists",
          render: () => (
            <div className="px-4 pt-4 pb-bottom-stack">
              <BillboardEntryGrid
                chartId="artist-100"
                group="artists"
                date={billboardDate}
              />
            </div>
          ),
        },
      ]}
    />
  );
}
