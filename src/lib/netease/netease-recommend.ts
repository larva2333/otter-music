import type { MusicTrack } from "@/types/music";
import { logger } from "@/lib/logger";
import {
  getDailyRecommendSongs,
  getPersonalFmSongs,
  getPlayRecord,
  getShuffledRecommendSongs,
  getSimiSongs,
  search,
  type NeteasePlayRecordItem,
} from "./netease-api";

const TARGET_RECOMMEND_COUNT = 30;
const SEED_TARGET_COUNT = 5;
const MAX_SEED_SCAN = 14;
const MAX_CACHE_SIZE = 500;
const SIMI_CACHE_TTL_MS = 30 * 60 * 1000;

/** 跨平台歌曲名+歌手 -> 网易云数字 ID 的会话缓存（避免重复搜索） */
const resolvedNeteaseIdCache = new Map<string, number | null>();
/** 单曲相似结果短期缓存：songId -> { tracks, ts } */
const simiSongsCache = new Map<number, { tracks: MusicTrack[]; ts: number }>();

export function clearRecommendMemoryCache() {
  resolvedNeteaseIdCache.clear();
  simiSongsCache.clear();
}

export interface RecommendDeps {
  getSimiSongs: (
    songId: string | number,
    cookie?: string
  ) => Promise<MusicTrack[]>;
  getPlayRecord: (
    uid: number,
    type?: 0 | 1,
    cookie?: string
  ) => Promise<NeteasePlayRecordItem[]>;
  getPersonalFmSongs: (cookie?: string) => Promise<MusicTrack[]>;
  getDailyRecommendSongs: (cookie?: string) => Promise<MusicTrack[]>;
  getShuffledRecommendSongs: (cookie?: string) => Promise<MusicTrack[]>;
  searchNeteaseId: (
    track: MusicTrack,
    cookie: string
  ) => Promise<number | null>;
}

export interface PersonalizedRecommendParams {
  cookie?: string;
  userId?: number | null;
  history?: MusicTrack[];
  playCounts?: Record<string, number>;
  favorites?: MusicTrack[];
  /** 批次号：0 为首屏加载，1,2,... 为「换一批」 */
  batchIndex?: number;
  /** 之前已经展示过的歌 key，换一批时尽量避免重复 */
  excludeKeys?: Set<string>;
  /** 之前推荐池里拿到的高质量候选歌，供换一批做二跳相似裂变 */
  previousCandidates?: MusicTrack[];
  deps?: Partial<RecommendDeps>;
}

export interface PersonalizedRecommendResult {
  tracks: MusicTrack[];
  personalized: boolean;
  usedSeedCount: number;
}

const NON_ORIGINAL_TAGS =
  /(伴奏|纯音乐|钢琴版|钢琴曲|吉他版|八音盒|铃声|dj版|cover|翻唱|live|现场版|remix)/i;

/** 提取可跨源对比的歌名核心 */
export function normalizeTrackName(name: string): string {
  const stripped = name
    .replace(/[(（[【][^()（）[\]【】]*[)）\]】]/g, "")
    .replace(/\s*[-–—]\s*(live|伴奏|dj|remix).*$/i, "")
    .replace(/[^\p{L}\p{N}]+/gu, "")
    .toLowerCase();
  return (
    stripped ||
    name
      .replace(/[^\p{L}\p{N}]+/gu, "")
      .toLowerCase()
      .trim()
  );
}

/** 标准化单个歌手名 */
function normalizeArtistName(artist: string): string {
  return artist
    .replace(/[(（[【][^()（）[\]【】]*[)）\]】]/g, "")
    .replace(/[^\p{L}\p{N}]+/gu, "")
    .toLowerCase();
}

/** 用于跨平台去重与历史匹配的统一身份键 */
export function getTrackIdentityKey(track: MusicTrack): string {
  const nameKey = normalizeTrackName(track.name || "");
  const artistKey = normalizeArtistName(track.artist?.[0] || "");
  if (nameKey && artistKey) return `${nameKey}::${artistKey}`;
  if (nameKey) return `${nameKey}::id_${track.id}`;
  return `id::${track.source}_${track.id}`;
}

function isUnknownArtist(artist: string): boolean {
  const lower = artist.trim().toLowerCase();
  return !lower || lower === "未知歌手" || lower === "unknown";
}

function extractNumericNeteaseId(track: MusicTrack): number | null {
  const isNeteaseSource =
    track.source === "_netease" || track.source === "netease";
  const raw = String(track.url_id || track.id || "");
  if (!isNeteaseSource && !/^(netrack_|ne_track_)/.test(raw)) {
    return null;
  }
  const num = Number(raw.replace(/^(netrack_|ne_track_)/, ""));
  return Number.isFinite(num) && num > 0 ? num : null;
}

/** 从网易云搜索结果中精确挑选原唱歌曲 ID（严防同名翻唱/纯音乐错配） */
async function defaultSearchNeteaseId(
  track: MusicTrack,
  cookie: string
): Promise<number | null> {
  const directId = extractNumericNeteaseId(track);
  if (directId) return directId;

  const cacheKey = getTrackIdentityKey(track);
  if (resolvedNeteaseIdCache.has(cacheKey)) {
    return resolvedNeteaseIdCache.get(cacheKey) ?? null;
  }

  const rawName = (track.name || "").trim();
  if (!rawName) return null;
  const primaryArtist = (track.artist?.[0] || "").trim();
  const hasValidArtist = !isUnknownArtist(primaryArtist);
  const keyword = hasValidArtist ? `${rawName} ${primaryArtist}` : rawName;

  let matchedId: number | null = null;
  try {
    const res = await search(keyword, 1, 1, 6, cookie);
    const songs = res.data?.result?.songs ?? [];
    const targetNameKey = normalizeTrackName(rawName);
    const targetArtistKey = hasValidArtist
      ? normalizeArtistName(primaryArtist)
      : "";
    const seedHasSpecialTag = NON_ORIGINAL_TAGS.test(rawName);

    let bestScore = 0;
    for (const song of songs) {
      if (!song?.id || !song?.name) continue;
      const candNameKey = normalizeTrackName(song.name);
      if (!candNameKey) continue;

      const nameExact = candNameKey === targetNameKey;
      const nameContains =
        nameExact ||
        candNameKey.includes(targetNameKey) ||
        targetNameKey.includes(candNameKey);
      if (!nameContains) continue;

      const artists = (song.ar || song.artists || []).map((a) =>
        normalizeArtistName(a.name || "")
      );
      if (targetArtistKey) {
        const artistMatch = artists.some(
          (a) =>
            a &&
            (a === targetArtistKey ||
              a.includes(targetArtistKey) ||
              targetArtistKey.includes(a))
        );
        if (!artistMatch) continue;
      }

      if (!seedHasSpecialTag && NON_ORIGINAL_TAGS.test(song.name)) {
        continue;
      }

      let score = nameExact ? 10 : 5;
      if (song.fee !== 1 && song.fee !== 4) score += 2;
      if (score > bestScore) {
        bestScore = score;
        matchedId = Number(song.id) || null;
      }
    }
  } catch (err) {
    logger.warn(
      "NetEaseRecommend",
      `searchNeteaseId failed for ${rawName}`,
      err instanceof Error ? err : undefined
    );
  }

  if (resolvedNeteaseIdCache.size >= MAX_CACHE_SIZE) {
    const firstKey = resolvedNeteaseIdCache.keys().next().value;
    if (firstKey !== undefined) resolvedNeteaseIdCache.delete(firstKey);
  }
  resolvedNeteaseIdCache.set(cacheKey, matchedId);
  return matchedId;
}

async function fetchSimiWithCache(
  songId: number,
  cookie: string,
  fetcher: RecommendDeps["getSimiSongs"]
): Promise<MusicTrack[]> {
  const cached = simiSongsCache.get(songId);
  if (cached && Date.now() - cached.ts < SIMI_CACHE_TTL_MS) {
    return cached.tracks;
  }
  const tracks = await fetcher(songId, cookie).catch(() => [] as MusicTrack[]);
  if (simiSongsCache.size >= MAX_CACHE_SIZE) {
    const firstKey = simiSongsCache.keys().next().value;
    if (firstKey !== undefined) simiSongsCache.delete(firstKey);
  }
  simiSongsCache.set(songId, { tracks, ts: Date.now() });
  return tracks;
}

interface WeightedSeed {
  track: MusicTrack;
  identityKey: string;
  weight: number;
  artistKey: string;
}

/** 融合本地播放历史+播放次数、红心喜欢、网易云听歌排行生成加权种子列表 */
function buildWeightedSeeds(
  history: MusicTrack[],
  playCounts: Record<string, number>,
  favorites: MusicTrack[],
  playRecords: NeteasePlayRecordItem[]
): WeightedSeed[] {
  const map = new Map<string, WeightedSeed>();

  const upsert = (track: MusicTrack, deltaWeight: number) => {
    if (!track?.name) return;
    const key = getTrackIdentityKey(track);
    const existing = map.get(key);
    const artistKey = normalizeArtistName(track.artist?.[0] || "") || key;
    if (!existing) {
      map.set(key, {
        track,
        identityKey: key,
        weight: deltaWeight,
        artistKey,
      });
      return;
    }
    existing.weight += deltaWeight;
    // 如果新记录本身就是网易云曲目，优先保留它做直查（免搜索）
    if (
      extractNumericNeteaseId(track) &&
      !extractNumericNeteaseId(existing.track)
    ) {
      existing.track = track;
    }
  };

  history.forEach((track, idx) => {
    const count = Math.min(Math.max(playCounts[track.id] || 1, 1), 30);
    const recencyBonus = Math.max(0, 12 - idx * 0.25);
    upsert(track, count * 4 + recencyBonus);
  });

  favorites
    .filter((t) => !t.is_deleted)
    .forEach((track, idx) => {
      const favBonus = 18 + Math.max(0, 4 - idx * 0.1);
      upsert(track, favBonus);
    });

  playRecords.slice(0, 30).forEach((rec, idx) => {
    const recordScore = Math.max(
      8,
      Math.round((rec.score || 100 - idx * 2) * 0.28)
    );
    upsert(rec.track, recordScore);
  });

  // 歌手多样性轻度重排：先按总分排序，然后确保前几个槽位不扎堆同一歌手
  const sorted = Array.from(map.values()).sort((a, b) => b.weight - a.weight);
  const diversified: WeightedSeed[] = [];
  const deferred: WeightedSeed[] = [];
  const artistBuckets = new Map<string, number>();

  for (const item of sorted) {
    const seen = artistBuckets.get(item.artistKey) || 0;
    if (seen < 2 || diversified.length >= 10) {
      diversified.push(item);
      artistBuckets.set(item.artistKey, seen + 1);
    } else {
      deferred.push(item);
    }
  }
  return [...diversified, ...deferred];
}

function diversifyTrackArtists(tracks: MusicTrack[]): MusicTrack[] {
  const result: MusicTrack[] = [];
  const pending = [...tracks];
  while (pending.length > 0) {
    let pickIndex = 0;
    const len = result.length;
    if (len >= 2) {
      const a1 = normalizeArtistName(result[len - 1].artist?.[0] || "");
      const a2 = normalizeArtistName(result[len - 2].artist?.[0] || "");
      if (a1 && a1 === a2) {
        const altIndex = pending.findIndex(
          (t) => normalizeArtistName(t.artist?.[0] || "") !== a1
        );
        if (altIndex >= 0) pickIndex = altIndex;
      }
    }
    const [picked] = pending.splice(pickIndex, 1);
    result.push(picked);
  }
  return result;
}

/**
 * 基于用户经常听的歌、红心收藏与网易云听歌记录生成精准单曲推荐。
 * - batchIndex = 0（首屏）：优先根据高权重常听/喜欢种子并发拉取相似单曲并共现加权；
 * - batchIndex > 0（换一批）：轮换种子窗口 + 二跳相似裂变 + 私人 FM，保持贴近口味。
 * - 若用户全无记录或匹配不到任何相似曲目，平稳回退官方日推 / 换一批。
 */
export async function getPersonalizedRecommendSongs(
  params: PersonalizedRecommendParams = {}
): Promise<PersonalizedRecommendResult> {
  const {
    cookie = "",
    userId = null,
    history = [],
    playCounts = {},
    favorites = [],
    batchIndex = 0,
    excludeKeys = new Set<string>(),
    previousCandidates = [],
    deps: partialDeps,
  } = params;

  const deps: RecommendDeps = {
    getSimiSongs,
    getPlayRecord,
    getPersonalFmSongs,
    getDailyRecommendSongs,
    getShuffledRecommendSongs,
    searchNeteaseId: defaultSearchNeteaseId,
    ...partialDeps,
  };

  // 已登录网易云且存在 userId 时，拉取近期听歌排行补充常听种子
  let playRecords: NeteasePlayRecordItem[] = [];
  if (userId && userId > 0) {
    playRecords = await deps.getPlayRecord(userId, 1, cookie).catch(() => []);
    if (playRecords.length === 0) {
      playRecords = await deps.getPlayRecord(userId, 0, cookie).catch(() => []);
    }
  }

  const allSeeds = buildWeightedSeeds(
    history,
    playCounts,
    favorites,
    playRecords
  );

  // 全无本地听歌/喜欢且无网易排行时，走原生官方推荐兜底
  if (allSeeds.length === 0) {
    const fallback =
      batchIndex === 0
        ? await deps.getDailyRecommendSongs(cookie)
        : await deps.getShuffledRecommendSongs(cookie);
    return {
      tracks: fallback,
      personalized: false,
      usedSeedCount: 0,
    };
  }

  // 根据 batchIndex 轮换选择起始偏移，确保「换一批」能切到不同的常听种子
  const rotatedSeeds: WeightedSeed[] = [];
  if (allSeeds.length > 0) {
    const startOffset =
      batchIndex === 0 ? 0 : (batchIndex * SEED_TARGET_COUNT) % allSeeds.length;
    for (let i = 0; i < Math.min(allSeeds.length, MAX_SEED_SCAN); i++) {
      rotatedSeeds.push(allSeeds[(startOffset + i) % allSeeds.length]);
    }
  }

  // 换一批时，补充最多 2 首上一批的高相关推荐作为「二跳相似裂变」种子
  const secondHopSeeds: WeightedSeed[] =
    batchIndex > 0
      ? previousCandidates
          .filter((t) => !!extractNumericNeteaseId(t))
          .slice(0, 3)
          .map((t) => ({
            track: t,
            identityKey: getTrackIdentityKey(t),
            weight: 16,
            artistKey: normalizeArtistName(t.artist?.[0] || "") || t.id,
          }))
      : [];

  const scanQueue = [...rotatedSeeds];
  if (secondHopSeeds.length > 0) {
    scanQueue.splice(Math.min(3, scanQueue.length), 0, ...secondHopSeeds);
  }

  const seedKeys = new Set(allSeeds.map((s) => s.identityKey));
  const recentHistoryKeys = new Set(
    history.slice(0, 15).map(getTrackIdentityKey)
  );

  // 分批并发解析种子 -> 调 simiSong，直到拿够 SEED_TARGET_COUNT 个有效种子或扫完上限
  const candidateScores = new Map<
    string,
    { track: MusicTrack; score: number; hitCount: number }
  >();
  let usedSeedCount = 0;
  const CHUNK_SIZE = 3;

  for (
    let i = 0;
    i < scanQueue.length && usedSeedCount < SEED_TARGET_COUNT;
    i += CHUNK_SIZE
  ) {
    const remainingNeeded = SEED_TARGET_COUNT - usedSeedCount;
    const chunk = scanQueue.slice(i, i + Math.min(CHUNK_SIZE, remainingNeeded));
    const chunkResults = await Promise.all(
      chunk.map(async (seed) => {
        const neteaseId = await deps.searchNeteaseId(seed.track, cookie);
        if (!neteaseId) return { seed, tracks: [] as MusicTrack[] };
        const simiTracks = await fetchSimiWithCache(
          neteaseId,
          cookie,
          deps.getSimiSongs
        );
        return { seed, tracks: simiTracks };
      })
    );

    for (const { seed, tracks } of chunkResults) {
      if (tracks.length === 0) continue;
      if (usedSeedCount >= SEED_TARGET_COUNT) break;
      usedSeedCount++;
      tracks.forEach((t, pos) => {
        const key = getTrackIdentityKey(t);
        // 避免推回用户最近刚刚听过或作为种子的同一首歌
        if (seedKeys.has(key) || recentHistoryKeys.has(key)) return;
        const baseScore = 30 + seed.weight * 0.4 + Math.max(0, 5 - pos) * 1.5;
        const existing = candidateScores.get(key);
        if (!existing) {
          candidateScores.set(key, { track: t, score: baseScore, hitCount: 1 });
        } else {
          // 多颗常听种子共同推荐同一首歌 -> 显著加权
          existing.hitCount += 1;
          existing.score += 22 + Math.max(0, 5 - pos);
        }
      });
    }
  }

  // 根据 batchIndex 并发补充官方每日推荐 / 私人 FM（保持新鲜感并防止全无版权种子导致空列表）
  const needSupplementary =
    candidateScores.size < TARGET_RECOMMEND_COUNT || usedSeedCount === 0;
  let supplementaryTracks: MusicTrack[] = [];

  if (needSupplementary) {
    if (batchIndex === 0) {
      supplementaryTracks = await deps
        .getDailyRecommendSongs(cookie)
        .catch(() => [] as MusicTrack[]);
    } else {
      const [fmTracks, dailyTracks] = await Promise.all([
        deps.getPersonalFmSongs(cookie).catch(() => [] as MusicTrack[]),
        deps.getDailyRecommendSongs(cookie).catch(() => [] as MusicTrack[]),
      ]);
      supplementaryTracks = [...fmTracks, ...dailyTracks];
    }
  }

  // 合并候选项与补充曲目，执行排除与排序
  const merged = Array.from(candidateScores.values())
    .filter((item) => !excludeKeys.has(getTrackIdentityKey(item.track)))
    .sort((a, b) => b.score - a.score)
    .map((item) => item.track);

  const seenKeys = new Set(merged.map(getTrackIdentityKey));

  // 首屏若已有足够相似推荐，仍然允许尾随最多 5 首非重复的日推补充探索；
  // 换一批或相似数量不足时尽量补满 30 首
  const maxSuppAllowed =
    merged.length >= 22 && batchIndex === 0
      ? 5
      : TARGET_RECOMMEND_COUNT - merged.length;

  let addedSupp = 0;
  for (const t of supplementaryTracks) {
    if (addedSupp >= maxSuppAllowed) break;
    const key = getTrackIdentityKey(t);
    if (
      seenKeys.has(key) ||
      excludeKeys.has(key) ||
      recentHistoryKeys.has(key)
    ) {
      continue;
    }
    seenKeys.add(key);
    merged.push(t);
    addedSupp++;
  }

  // 极端兜底：如果换一批时有效推荐仍不足 15 首（如全无版权种子且私人FM只有几首），补足随机歌单
  if (batchIndex > 0 && merged.length < 15) {
    const shuffled = await deps
      .getShuffledRecommendSongs(cookie)
      .catch(() => [] as MusicTrack[]);
    for (const t of shuffled) {
      if (merged.length >= TARGET_RECOMMEND_COUNT) break;
      const key = getTrackIdentityKey(t);
      if (seenKeys.has(key) || excludeKeys.has(key)) continue;
      seenKeys.add(key);
      merged.push(t);
    }
  }

  // 如果连排除了 excludeKeys 后仍过少（比如连续换批很多次且种子都刷过一遍），允许放宽 excludeKeys
  if (merged.length < 10 && excludeKeys.size > 0) {
    for (const item of Array.from(candidateScores.values()).sort(
      (a, b) => b.score - a.score
    )) {
      if (merged.length >= TARGET_RECOMMEND_COUNT) break;
      const key = getTrackIdentityKey(item.track);
      if (!seenKeys.has(key)) {
        seenKeys.add(key);
        merged.push(item.track);
      }
    }
    for (const t of supplementaryTracks) {
      if (merged.length >= TARGET_RECOMMEND_COUNT) break;
      const key = getTrackIdentityKey(t);
      if (!seenKeys.has(key)) {
        seenKeys.add(key);
        merged.push(t);
      }
    }
  }

  // 最后兜底
  if (merged.length === 0) {
    const fallback =
      batchIndex === 0
        ? await deps.getDailyRecommendSongs(cookie)
        : await deps.getShuffledRecommendSongs(cookie);
    return {
      tracks: fallback,
      personalized: false,
      usedSeedCount,
    };
  }

  const finalTracks = diversifyTrackArtists(
    merged.slice(0, TARGET_RECOMMEND_COUNT)
  );
  logger.info(
    "NetEaseRecommend",
    `batch=${batchIndex} seeds=${allSeeds.length} used=${usedSeedCount} simiCandidates=${candidateScores.size} final=${finalTracks.length}`
  );

  return {
    tracks: finalTracks,
    personalized: usedSeedCount > 0 || playRecords.length > 0,
    usedSeedCount,
  };
}
