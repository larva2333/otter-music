import { useEffect, useRef, useState } from "react";
import toast from "react-hot-toast";
import { logger } from "@/lib/logger";
import { fadeOutAndPause } from "@/lib/audio-fade";
import { resolveTrackUrl } from "@/lib/audio-resolver";
import { musicApi } from "@/lib/music-api";
import { XiaoAi, isXiaoAiSupported } from "@/plugins/xiaoai";
import {
  getConversations,
  isFlacStreamUrl,
  playByUrl,
  playerGetStatus,
  playerPause,
  playerPlay,
  playerSetLoop,
  playerSetPosition,
  playerSetVolume,
  playerStop,
  prepareCastUrl,
  supportsCastStartOffset,
  textToSpeech,
} from "@/lib/xiaoai/mina-client";
import { parseVoiceCommand } from "@/lib/xiaoai/voice-commands";
import { probeStreamUrl } from "@/lib/xiaoai/stream-probe";
import { useMusicStore } from "@/store/music-store";
import { useXiaoAiStore } from "@/store/xiaoai-store";
import type { MusicTrack } from "@/types/music";

const SINGLE_QUALITY_SOURCES = new Set([
  "local",
  "bilibili",
  "podcast",
  "jamendo",
  "higequ",
  "alist",
]);

async function isStreamReachable(url: string): Promise<boolean> {
  if (!isXiaoAiSupported() || !url.startsWith("http")) return true;
  // 本地代理或 localhost 无需远程探测
  if (url.includes("127.0.0.1") || url.includes("localhost")) return true;
  try {
    const res = await probeStreamUrl(url);
    if (!res.ok) {
      logger.warn(
        "useXiaoAiCast",
        `Stream probe failed: status=${res.status} error=${res.error ?? ""}`
      );
    }
    return res.ok;
  } catch {
    return true;
  }
}

async function resolveSpeakerCompatibleUrl(
  track: MusicTrack | undefined,
  currentAudioUrl: string
): Promise<string> {
  const isFlac = isFlacStreamUrl(currentAudioUrl, track?.audioFormat);
  if (!isFlac) {
    // 非 FLAC 先探测是否过期（如 410 Gone）；过期则走完整取链刷新
    const ok = await isStreamReachable(currentAudioUrl);
    if (ok || !track || SINGLE_QUALITY_SOURCES.has(track.source)) {
      return currentAudioUrl;
    }
    for (const br of [320, 192, 128]) {
      try {
        const refreshed = await resolveTrackUrl(track, br, {
          forceRefresh: true,
        });
        if (refreshed.url && !isFlacStreamUrl(refreshed.url)) {
          logger.info(
            "useXiaoAiCast",
            `Refreshed expired stream for speaker at ${br}kbps`
          );
          return refreshed.url;
        }
      } catch {
        // 继续尝试下一档位
      }
    }
    return currentAudioUrl;
  }

  if (!track || SINGLE_QUALITY_SOURCES.has(track.source)) {
    return currentAudioUrl;
  }

  for (const br of [320, 192, 128]) {
    for (const forceRefresh of [false, true]) {
      try {
        const res = await resolveTrackUrl(track, br, { forceRefresh });
        if (!res.url || isFlacStreamUrl(res.url)) {
          if (!forceRefresh) continue;
          break;
        }
        const ok = await isStreamReachable(res.url);
        if (ok) {
          logger.info(
            "useXiaoAiCast",
            `Switched speaker stream from FLAC to ${br}kbps`
          );
          return res.url;
        }
      } catch {
        // 忽略单次失败，继续尝试
      }
    }
  }
  return currentAudioUrl;
}

const STATUS_POLL_INTERVAL_MS = 3000;
/** 接近曲尾时加密轮询，尽快发现音箱播完（含固件自行重播）并及时切歌 */
const NEAR_END_POLL_INTERVAL_MS = 500;
/** 刚推流/切歌/seek 后加密轮询，等音箱真正出声就立即把本地时钟对齐 */
const INITIAL_SYNC_POLL_INTERVAL_MS = 300;
/** 推流/切歌后被替换的旧流可能还会上报一小段时间，短暂忽略 */
const IGNORE_AFTER_PUSH_MS = 700;
/** 刚起播时音箱位置应在流开头附近，超过这个值多半还是旧流状态 */
const INITIAL_SYNC_MIN_POS_MS = 250;
const INITIAL_SYNC_MAX_POS_MS = 2000;
/**
 * 判断位置是否属于本次推流的新流时的余量：playByUrl 请求返回前音箱可能已起播，
 * 上报位置可以比「推流成功后经过的时间」多出几秒
 */
const SYNC_POSITION_SLACK_MS = 5000;
/** 播放中与音箱上报位置的偏差超过该值才校正，避免轮询网络延迟造成歌词抖动 */
const POSITION_RESYNC_THRESHOLD_SEC = 1.2;
/** 投放模式下本地进度/歌词的平滑推进步长 */
const CAST_TICK_MS = 250;
const VOICE_POLL_INTERVAL_MS = 2500;
const VOICE_MAX_AGE_MS = 25000;
const AUTO_NEXT_GRACE_MS = 5000;
/** 推流后音箱一直停在 paused（没起播本次流）：多久后补发一次 play 唤醒 */
const STUCK_PAUSED_NUDGE_MS = 2000;
/** 补发 play 后仍停在 paused：多久后 stop 并换新流重推一次 */
const STUCK_PAUSED_REPUSH_MS = 3000;
/** 同一首卡在 paused 时最多重推次数，避免死循环 */
const MAX_STUCK_REPUSH = 1;
/**
 * 裁剪流剩余不足该时长时，固件播完直接停在 paused 也按播完处理；
 * 剩余更长的流若一直 paused 属于「没起播」，要走唤醒/重推自愈，绝不能连环切歌
 */
const TAIL_STREAM_MAX_REMAINING_SEC = 6;
/** 自动切歌防抖：避免一轮播完被多条状态重复触发切歌 */
const END_DEBOUNCE_MS = 1200;
/** 硬件音量键步进 */
const SPEAKER_VOLUME_STEP = 5;
/**
 * L05C 等固件把音箱最低音量钳在 5（设 0/1~4 都会回到 5 且仍有声音）。
 * UI 里 0 表示静音：到 0 时暂停播放保证真正无声，再加音量时恢复。
 */
const SPEAKER_MIN_AUDIBLE_VOLUME = 5;

export function useXiaoAiCast(
  audioRef: React.RefObject<HTMLAudioElement | null>
) {
  const castEnabled = useXiaoAiStore((s) => s.castEnabled);
  const castingState = useXiaoAiStore((s) => s.castingState);
  const selectedDeviceId = useXiaoAiStore((s) => s.selectedDeviceId);
  const proxyAllStreams = useXiaoAiStore((s) => s.proxyAllStreams);
  const voiceCommandEnabled = useXiaoAiStore((s) => s.voiceCommandEnabled);
  const hasAuth = useXiaoAiStore((s) => Boolean(s.auth?.serviceToken));

  const currentAudioUrl = useMusicStore((s) => s.currentAudioUrl);
  const isLoading = useMusicStore((s) => s.isLoading);
  const isPlaying = useMusicStore((s) => s.isPlaying);
  const currentTrackId = useMusicStore((s) => s.queue[s.currentIndex]?.id);
  const seekTargetTime = useMusicStore((s) => s.seekTargetTime);
  const seekTimestamp = useMusicStore((s) => s.seekTimestamp);

  const lastPushedKeyRef = useRef<string | null>(null);
  /** 正在推送中的 key：成功前不写 lastPushedKey，被取消后要放行重推 */
  const inFlightPushKeyRef = useRef<string | null>(null);
  const lastPushedTrackIdRef = useRef<string | undefined>(undefined);
  const lastSpeakerAudioUrlRef = useRef<string | null>(null);
  /** lastSpeakerAudioUrlRef 对应的曲目：切歌后避免把上一首的 URL 拿来本机续播 */
  const lastSpeakerTrackIdRef = useRef<string | undefined>(undefined);
  const streamBaseTimeRef = useRef<number>(0);
  const lastPushedAtRef = useRef<number>(0);
  const seenPlayingOnSpeakerRef = useRef(false);
  const isPushingRef = useRef(false);
  const prevCastEnabledRef = useRef(false);
  const prevDeviceIdRef = useRef<string | null>(null);
  const prevIsPlayingRef = useRef(isPlaying);
  /** 语音点歌触发的推流窗口：需先打断小爱默认回复，再推流与二次确认 */
  const voicePreemptUntilRef = useRef<number>(0);
  /** 每次推流一个代次：旧推流被取消后不许多写状态，也不许卡住 isPushingRef */
  const pushGenRef = useRef(0);
  /** 本次推流必须从曲目 0 秒开始（单曲循环 / 单曲队列重播），不能套用本地进度偏移 */
  const restartFromStartRef = useRef(false);
  /** 已探测过时长的曲目，切歌后需要重新探测，避免沿用上一首时长 */
  const probedDurationTrackRef = useRef<string | undefined>(undefined);
  const prevSpeakerPosMsRef = useRef<number>(-1);
  const ignorePollUntilRef = useRef<number>(0);
  const nearEndRef = useRef(false);
  const lastAutoAdvanceAtRef = useRef(0);
  /**
   * 已决定切到下一首/从头重播，但新曲目的流还没推到音箱：
   * 这段过渡期音箱上报的仍是上一首的状态，轮询必须忽略，
   * 否则会把刚切过去的下一首又当成「上一首播完」再跳掉
   */
  const awaitingTrackPushRef = useRef(false);
  /**
   * 本地进度时钟是否已对齐到音箱实际出声位置：
   * 推流后音箱要缓冲几秒才出声，对齐前本地进度/歌词必须冻结，
   * 否则歌词会领先声音好几秒（逐字歌词时最明显）。
   */
  const castTimeSyncedRef = useRef(false);
  /** 不支持代理偏移的格式（M4A/FLAC 等）：等音箱起播后发原生跳转的目标位置 */
  const nativeSeekTargetMsRef = useRef<number | null>(null);
  const nativeSeekSentAtRef = useRef(0);
  /** 硬件音量键刚调过：轮询回来的旧音量先别覆盖乐观更新的值 */
  const volumeHoldUntilRef = useRef(0);
  const volumeSendTimerRef = useRef<number | null>(null);
  const pendingVolumeRef = useRef<number | null>(null);
  /** 推流/seek 成功后自增：立即重置轮询定时器，别让旧的长间隔拖慢新流的起播同步 */
  const [pollResetSeq, setPollResetSeq] = useState(0);
  const [pushSeq, setPushSeq] = useState(0);
  /**
   * 推流后音箱一直停在 paused/stopped（没起播本次流）的自愈进度：
   * 先补发一次 play 唤醒，仍不起播再 stop + 换新流重推一次；
   * 换歌/seek/关闭投放时重置，避免上一首的计数影响新曲目
   */
  const stuckRecoveryRef = useRef({
    nudgedAt: 0,
    repushCount: 0,
    gaveUp: false,
  });
  /** 下一次推流强制注册新的代理流地址（卡死重推时避免音箱继续用旧缓冲） */
  const forceNewStreamRef = useRef(false);

  const resetStuckRecovery = () => {
    stuckRecoveryRef.current = { nudgedAt: 0, repushCount: 0, gaveUp: false };
  };

  /** 当前曲目从头重播（不续播旧进度）：清空偏移并把同一 URL 重新推给音箱 */
  const restartCurrentTrackFromStart = () => {
    const ms = useMusicStore.getState();
    awaitingTrackPushRef.current = true;
    restartFromStartRef.current = true;
    resetStuckRecovery();
    streamBaseTimeRef.current = 0;
    nativeSeekTargetMsRef.current = null;
    nativeSeekSentAtRef.current = 0;
    lastPushedKeyRef.current = null;
    inFlightPushKeyRef.current = null;
    seenPlayingOnSpeakerRef.current = false;
    prevSpeakerPosMsRef.current = -1;
    nearEndRef.current = false;
    lastAutoAdvanceAtRef.current = Date.now();
    castTimeSyncedRef.current = false;
    ignorePollUntilRef.current = Date.now() + IGNORE_AFTER_PUSH_MS;
    ms.setAudioCurrentTime(0);
    ms.setIsPlaying(true);
    setPushSeq((n) => n + 1);
  };

  /** 音箱播完一首：按当前循环模式切下一首或单曲重播（从 0 开始） */
  const handleSpeakerTrackEnded = () => {
    const ms = useMusicStore.getState();
    if (!ms.isPlaying) return;
    const now = Date.now();
    if (now - lastAutoAdvanceAtRef.current < END_DEBOUNCE_MS) return;
    lastAutoAdvanceAtRef.current = now;
    resetStuckRecovery();
    seenPlayingOnSpeakerRef.current = false;
    prevSpeakerPosMsRef.current = -1;
    nearEndRef.current = false;
    castTimeSyncedRef.current = false;
    nativeSeekTargetMsRef.current = null;
    nativeSeekSentAtRef.current = 0;
    ignorePollUntilRef.current = now + IGNORE_AFTER_PUSH_MS;

    if (ms.isRepeat || ms.queue.length <= 1) {
      awaitingTrackPushRef.current = true;
      restartCurrentTrackFromStart();
      return;
    }
    if (ms.queue.length === 0) return;
    awaitingTrackPushRef.current = true;
    lastPushedKeyRef.current = null;
    streamBaseTimeRef.current = 0;
    ms.setCurrentIndexAndPlay((ms.currentIndex + 1) % ms.queue.length);
  };

  /**
   * 推流后音箱卡在 paused/stopped 不起播：先 stop 清掉播放器卡住的状态，
   * 再强制换一条新的代理流地址重推一次
   */
  const repushStuckStream = async (deviceId: string) => {
    try {
      await playerStop(deviceId);
    } catch {
      // 即使 stop 失败也继续重推
    }
    const xiaoai = useXiaoAiStore.getState();
    if (
      !xiaoai.castEnabled ||
      xiaoai.selectedDeviceId !== deviceId ||
      !useMusicStore.getState().isPlaying
    ) {
      return;
    }
    awaitingTrackPushRef.current = true;
    lastPushedKeyRef.current = null;
    inFlightPushKeyRef.current = null;
    forceNewStreamRef.current = true;
    prevSpeakerPosMsRef.current = -1;
    nearEndRef.current = false;
    castTimeSyncedRef.current = false;
    nativeSeekTargetMsRef.current = null;
    nativeSeekSentAtRef.current = 0;
    ignorePollUntilRef.current = Date.now() + IGNORE_AFTER_PUSH_MS;
    setPushSeq((n) => n + 1);
  };

  // 0.5 切歌过渡期：手动切歌同样会经过「旧曲停止 → 新曲取链 → 推流」的空档，
  // 这期间音箱上报的还是旧曲状态，先冻结轮询的进度同步与播完判定，
  // 等新曲真正推流成功（或失败）后再恢复
  const prevCastTrackIdRef = useRef<string | undefined>(currentTrackId);
  useEffect(() => {
    const prevTrackId = prevCastTrackIdRef.current;
    prevCastTrackIdRef.current = currentTrackId;
    if (!castEnabled || prevTrackId === currentTrackId) return;
    awaitingTrackPushRef.current = true;
    resetStuckRecovery();
    castTimeSyncedRef.current = false;
    prevSpeakerPosMsRef.current = -1;
    nearEndRef.current = false;
    streamBaseTimeRef.current = 0;
    nativeSeekTargetMsRef.current = null;
    nativeSeekSentAtRef.current = 0;
    ignorePollUntilRef.current = Date.now() + IGNORE_AFTER_PUSH_MS;
  }, [currentTrackId, castEnabled]);

  // 1. 推流：开启投放、切歌完成（!isLoading）或切换音箱时推送音频 URL 到小爱音箱
  useEffect(() => {
    if (!castEnabled || !selectedDeviceId || !currentAudioUrl || isLoading) {
      return;
    }
    // 同一提交里前面的加载器 effect 可能已经切歌/清空了 URL；
    // 用实时 store 复核，绝不用上一首的 URL 去配新曲目推给音箱
    const liveState = useMusicStore.getState();
    if (
      liveState.isLoading ||
      liveState.currentAudioUrl !== currentAudioUrl ||
      (liveState.queue[liveState.currentIndex]?.id ?? undefined) !==
        currentTrackId
    ) {
      return;
    }

    const pushKey = `${selectedDeviceId}::${currentTrackId ?? ""}::${currentAudioUrl}`;
    if (lastPushedKeyRef.current === pushKey) {
      // 音箱上已经是这条流（例如切走又切回同一首）：过渡期结束，恢复轮询
      awaitingTrackPushRef.current = false;
      return;
    }
    if (inFlightPushKeyRef.current === pushKey) {
      return;
    }

    const gen = ++pushGenRef.current;
    const restartFromStart = restartFromStartRef.current;
    const forceNewStream = forceNewStreamRef.current;
    forceNewStreamRef.current = false;
    // 本机播放时 store 的 currentAudioTime 被 timeupdate 节流（最多滞后 1s）；
    // 来回投放/切回本机会把这 1s 一段段累积成进度不同步，取音频元素实时进度更准
    const localAudioEl = audioRef.current;
    const hasLiveLocalAudio = Boolean(
      localAudioEl &&
      localAudioEl.readyState > 0 &&
      Number.isFinite(localAudioEl.currentTime)
    );
    const localAudioTime = hasLiveLocalAudio
      ? localAudioEl!.currentTime
      : useMusicStore.getState().currentAudioTime || 0;
    const prePushTime = restartFromStart ? 0 : localAudioTime;
    // 本机正在播/停在某个进度（含本地切歌后第一次投放、暂停后投放）时接续该进度；
    // 投放中由音箱自动切到下一首时本机元素已被清空，prePushTime=0 自然从头播。
    const isSameTrackResume =
      !restartFromStart &&
      (hasLiveLocalAudio ||
        lastPushedTrackIdRef.current === undefined ||
        lastPushedTrackIdRef.current === currentTrackId);
    const shouldResumeAtTime = isSameTrackResume && prePushTime > 2;

    inFlightPushKeyRef.current = pushKey;
    isPushingRef.current = true;
    seenPlayingOnSpeakerRef.current = false;
    prevSpeakerPosMsRef.current = -1;
    nearEndRef.current = false;
    castTimeSyncedRef.current = false;
    nativeSeekTargetMsRef.current = null;
    nativeSeekSentAtRef.current = 0;
    ignorePollUntilRef.current = Date.now() + IGNORE_AFTER_PUSH_MS;
    lastPushedAtRef.current = Date.now();

    let cancelled = false;

    const probeMetadataDuration = (url: string) => {
      if (
        probedDurationTrackRef.current === currentTrackId &&
        useMusicStore.getState().duration > 0
      )
        return;
      if (typeof Audio === "undefined") return;
      const probe = new Audio();
      probe.preload = "metadata";
      probe.muted = true;
      let cleaned = false;
      const cleanup = () => {
        if (cleaned) return;
        cleaned = true;
        probe.onloadedmetadata = null;
        probe.onerror = null;
        probe.src = "";
      };
      const timer = window.setTimeout(cleanup, 6000);
      probe.onloadedmetadata = () => {
        window.clearTimeout(timer);
        if (
          !cancelled &&
          Number.isFinite(probe.duration) &&
          probe.duration > 0
        ) {
          probedDurationTrackRef.current = currentTrackId;
          useMusicStore.getState().setDuration(probe.duration);
        }
        cleanup();
      };
      probe.onerror = () => {
        window.clearTimeout(timer);
        cleanup();
      };
      probe.src = url;
    };

    const pushToSpeaker = async () => {
      const store = useXiaoAiStore.getState();
      const activeDevice = store.devices.find(
        (d) => d.deviceID === selectedDeviceId
      );
      store.setCastingState("connecting");
      store.setLastError(null);

      // 立即静音暂停本地音频，防止双端同时出声
      if (audioRef.current) {
        void fadeOutAndPause(audioRef.current);
      }

      try {
        const musicSnapshot = useMusicStore.getState();
        const activeTrack =
          musicSnapshot.currentIndex >= 0
            ? musicSnapshot.queue[musicSnapshot.currentIndex]
            : undefined;
        const speakerAudioUrl = await resolveSpeakerCompatibleUrl(
          activeTrack,
          currentAudioUrl
        );
        if (cancelled) return;
        lastSpeakerAudioUrlRef.current = speakerAudioUrl;
        lastSpeakerTrackIdRef.current = currentTrackId;

        probeMetadataDuration(speakerAudioUrl);
        const totalSec = useMusicStore.getState().duration || 0;
        // 只有 MP3 能安全用代理字节偏移续播；M4A/FLAC 从中间字节切开缺文件头无法解码。
        // 这些格式改为推完整流（从 0 起），起播后再发音箱原生跳转，
        // 本地时钟以音箱上报的实际位置为准，避免进度/歌词与声音错位。
        const useProxyOffset =
          shouldResumeAtTime &&
          totalSec > 10 &&
          supportsCastStartOffset(speakerAudioUrl, activeTrack?.audioFormat);
        const startRatio = useProxyOffset
          ? Math.min(0.98, Math.max(0, prePushTime / totalSec))
          : 0;
        streamBaseTimeRef.current = useProxyOffset ? prePushTime : 0;
        nativeSeekTargetMsRef.current =
          shouldResumeAtTime && !useProxyOffset
            ? Math.round(prePushTime * 1000)
            : null;
        nativeSeekSentAtRef.current = 0;
        // 从头重播/卡死重推时强制注册新的代理流地址：URL 变了音箱才会真的重载，而不是继续旧缓冲
        const castUrl = await prepareCastUrl(
          speakerAudioUrl,
          proxyAllStreams,
          startRatio,
          restartFromStart || forceNewStream,
          useProxyOffset ? Math.round(prePushTime * 1000) : undefined
        );
        if (cancelled) return;

        const isVoicePreempt = Date.now() < voicePreemptUntilRef.current;
        if (isVoicePreempt) {
          // 语音唤起小爱时，小爱云端会下发默认 TTS 或默认音乐，
          // 先发送 stop 打断并等 700ms 再推我们的流，避免被小爱默认逻辑顶掉
          await playerStop(selectedDeviceId).catch(() => {});
          await new Promise((r) => setTimeout(r, 700));
          if (cancelled) return;
        }

        await playByUrl(
          selectedDeviceId,
          castUrl,
          activeDevice?.hardware,
          store.compatibilityMap[selectedDeviceId]
        );
        if (cancelled) return;

        // 推流成功后才记成功态：失败的/被取消的那次不能占住去重 key
        lastPushedKeyRef.current = pushKey;
        lastPushedTrackIdRef.current = currentTrackId;
        inFlightPushKeyRef.current = null;
        awaitingTrackPushRef.current = false;
        // 新流已下发：从这一刻重新计时「卡在 paused」的唤醒/重推（重推次数不清零，避免死循环）
        stuckRecoveryRef.current.nudgedAt = 0;
        if (restartFromStartRef.current === restartFromStart) {
          restartFromStartRef.current = false;
        }
        castTimeSyncedRef.current = false;
        ignorePollUntilRef.current = Date.now() + IGNORE_AFTER_PUSH_MS;
        // 立刻把轮询切回 300ms 起播同步节奏（旧定时器可能还按 3s 间隔排着）
        setPollResetSeq((n) => n + 1);
        // 让音箱侧播完进入停止而不是自带循环重播（不支持/被拒绝的固件忽略即可）
        void playerSetLoop(selectedDeviceId, 2).catch(() => {});

        if (isVoicePreempt) {
          // 2.2s 后复检音箱是否被小爱自己的默认逻辑抢占，若未处于 playing 则补推一次
          setTimeout(() => {
            if (cancelled) return;
            void playerGetStatus(selectedDeviceId)
              .then((st) => {
                if (cancelled || !st || st.status === 1) return;
                return playByUrl(
                  selectedDeviceId,
                  castUrl,
                  activeDevice?.hardware,
                  useXiaoAiStore.getState().compatibilityMap[selectedDeviceId]
                );
              })
              .catch(() => {});
          }, 2200);
        }

        lastPushedAtRef.current = Date.now();
        useXiaoAiStore.getState().setCastingState("playing");
        const musicStore = useMusicStore.getState();
        musicStore.setAudioCurrentTime(shouldResumeAtTime ? prePushTime : 0);
        musicStore.setIsPlaying(true);

        // 音量在 0（静音）时切到新曲也保持无声：推送后立即暂停，等音量加回再恢复
        if (useXiaoAiStore.getState().speakerMuted) {
          useXiaoAiStore.getState().setSpeakerPausedByMute(true);
          await playerPause(selectedDeviceId).catch(() => {});
          if (!cancelled) {
            useXiaoAiStore.getState().setCastingState("paused");
          }
        }

        // 非 MP3 的原生跳转不在这里盲发：等轮询确认音箱开始播放（position 前进）
        // 后再发 player_set_position，并由轮询核对是否真的跳到了目标位置。
      } catch (err) {
        if (cancelled) return;
        awaitingTrackPushRef.current = false;
        const msg = err instanceof Error ? err.message : "投放到小爱音箱失败";
        logger.error("useXiaoAiCast", "Push audio to XiaoAi failed", err);
        useXiaoAiStore.getState().setCastingState("error");
        useXiaoAiStore.getState().setLastError(msg);
        toast.error(msg);
      } finally {
        if (!cancelled) {
          isPushingRef.current = false;
        }
      }
    };

    void pushToSpeaker();

    return () => {
      cancelled = true;
      if (pushGenRef.current === gen) pushGenRef.current++;
      if (inFlightPushKeyRef.current === pushKey) {
        inFlightPushKeyRef.current = null;
        isPushingRef.current = false;
      }
    };
  }, [
    castEnabled,
    selectedDeviceId,
    currentAudioUrl,
    isLoading,
    currentTrackId,
    proxyAllStreams,
    audioRef,
    pushSeq,
  ]);

  // 2. 同步播放 / 暂停控制到小爱音箱
  useEffect(() => {
    const prevPlaying = prevIsPlayingRef.current;
    prevIsPlayingRef.current = isPlaying;

    if (!castEnabled || !selectedDeviceId) return;
    if (prevPlaying === isPlaying) return;
    if (isPushingRef.current) return;

    const syncPlayState = async () => {
      try {
        if (isPlaying) {
          // 音量 0 时音箱是为了静音被暂停的：手动恢复播放先解除静音到最低可听档
          const xiaoaiNow = useXiaoAiStore.getState();
          if (xiaoaiNow.speakerMuted || xiaoaiNow.speakerVolume === 0) {
            xiaoaiNow.setSpeakerMuted(false);
            xiaoaiNow.setSpeakerPausedByMute(false);
            xiaoaiNow.setSpeakerVolume(SPEAKER_MIN_AUDIBLE_VOLUME);
            volumeHoldUntilRef.current = Date.now() + 4000;
            try {
              await playerSetVolume(
                selectedDeviceId,
                SPEAKER_MIN_AUDIBLE_VOLUME
              );
            } catch (err) {
              logger.warn(
                "useXiaoAiCast",
                "Unmute speaker before play failed",
                err
              );
            }
          }
          const staleOrNeverPlayed =
            !seenPlayingOnSpeakerRef.current ||
            Date.now() - lastPushedAtRef.current > 10 * 60 * 1000;
          if (staleOrNeverPlayed) {
            lastPushedKeyRef.current = null;
            inFlightPushKeyRef.current = null;
            restartFromStartRef.current = false;
            resetStuckRecovery();
            setPushSeq((n) => n + 1);
            return;
          }
          await playerPlay(selectedDeviceId);
          useXiaoAiStore.getState().setCastingState("playing");
        } else {
          await playerPause(selectedDeviceId);
          useXiaoAiStore.getState().setCastingState("paused");
        }
      } catch (err) {
        logger.warn("useXiaoAiCast", "Sync play/pause failed", err);
      }
    };

    void syncPlayState();
  }, [isPlaying, castEnabled, selectedDeviceId]);

  // 2.5 拖拽进度条（Seek）同步到小爱音箱：优先通过代理偏移重推 MP3 流，不支持偏移的格式兜底原生 player_set_position
  useEffect(() => {
    if (
      !castEnabled ||
      !selectedDeviceId ||
      seekTimestamp === 0 ||
      seekTargetTime < 0
    ) {
      return;
    }
    // 切歌取链/推流进行中先不消费这次 seek（seekTargetTime 保留），
    // 等新曲目的 URL 就绪或推流完成（pollResetSeq 变化）后再处理
    if (isLoading || isPushingRef.current) return;
    const liveMusic = useMusicStore.getState();
    if (!liveMusic.currentAudioUrl) {
      liveMusic.clearSeekTargetTime();
      return;
    }
    const targetSec = seekTargetTime;
    liveMusic.clearSeekTargetTime();
    resetStuckRecovery();

    const speakerUrl =
      (lastSpeakerTrackIdRef.current === currentTrackId
        ? lastSpeakerAudioUrlRef.current
        : null) || liveMusic.currentAudioUrl;
    const totalSec = liveMusic.duration || 0;
    const store = useXiaoAiStore.getState();
    const activeDevice = store.devices.find(
      (d) => d.deviceID === selectedDeviceId
    );

    // 代理字节偏移仅对 MP3 安全（见 supportsCastStartOffset）；
    // 其他格式走原生 player_set_position，本地进度由轮询向音箱实际位置对齐
    const canUseOffset =
      !!speakerUrl && totalSec > 10 && supportsCastStartOffset(speakerUrl);

    if (speakerUrl && totalSec > 10 && canUseOffset) {
      const ratio = Math.min(0.98, Math.max(0, targetSec / totalSec));
      isPushingRef.current = true;
      streamBaseTimeRef.current = targetSec;
      lastPushedAtRef.current = Date.now();
      seenPlayingOnSpeakerRef.current = false;
      prevSpeakerPosMsRef.current = -1;
      nearEndRef.current = false;
      castTimeSyncedRef.current = false;
      nativeSeekTargetMsRef.current = null;
      nativeSeekSentAtRef.current = 0;
      ignorePollUntilRef.current = Date.now() + IGNORE_AFTER_PUSH_MS;
      void (async () => {
        try {
          const castUrl = await prepareCastUrl(
            speakerUrl,
            proxyAllStreams,
            ratio,
            false,
            Math.round(targetSec * 1000)
          );
          await playByUrl(
            selectedDeviceId,
            castUrl,
            activeDevice?.hardware,
            useXiaoAiStore.getState().compatibilityMap[selectedDeviceId]
          );
          // 重推裁剪流后同样让音箱播完进入停止，而不是固件自行循环重播
          void playerSetLoop(selectedDeviceId, 2).catch(() => {});
          awaitingTrackPushRef.current = false;
          stuckRecoveryRef.current.nudgedAt = 0;
          lastPushedAtRef.current = Date.now();
          castTimeSyncedRef.current = false;
          ignorePollUntilRef.current = Date.now() + IGNORE_AFTER_PUSH_MS;
          setPollResetSeq((n) => n + 1);
          useMusicStore.getState().setAudioCurrentTime(targetSec);
          useMusicStore.getState().setIsPlaying(true);
        } catch (err) {
          logger.warn("useXiaoAiCast", "Seek via proxy offset failed", err);
          void playerSetPosition(
            selectedDeviceId,
            Math.round(targetSec * 1000)
          ).catch(() => {});
        } finally {
          isPushingRef.current = false;
        }
      })();
      return;
    }

    nativeSeekTargetMsRef.current = null;
    nativeSeekSentAtRef.current = 0;
    prevSpeakerPosMsRef.current = -1;
    void playerSetPosition(
      selectedDeviceId,
      Math.round(targetSec * 1000)
    ).catch((err) => {
      logger.warn("useXiaoAiCast", "Seek position on speaker failed", err);
    });
  }, [
    castEnabled,
    selectedDeviceId,
    seekTargetTime,
    seekTimestamp,
    currentAudioUrl,
    currentTrackId,
    isLoading,
    proxyAllStreams,
    pollResetSeq,
  ]);

  // 3. 关闭投放时暂停音箱并清理推流记录
  useEffect(() => {
    const wasEnabled = prevCastEnabledRef.current;
    const prevDevice = prevDeviceIdRef.current;
    prevCastEnabledRef.current = castEnabled;
    prevDeviceIdRef.current = selectedDeviceId;

    if (wasEnabled && !castEnabled) {
      lastPushedKeyRef.current = null;
      inFlightPushKeyRef.current = null;
      seenPlayingOnSpeakerRef.current = false;
      restartFromStartRef.current = false;
      castTimeSyncedRef.current = false;
      nativeSeekTargetMsRef.current = null;
      nativeSeekSentAtRef.current = 0;
      volumeHoldUntilRef.current = 0;
      useXiaoAiStore.getState().setSpeakerMuted(false);
      useXiaoAiStore.getState().setSpeakerPausedByMute(false);
      pendingVolumeRef.current = null;
      if (volumeSendTimerRef.current !== null) {
        window.clearTimeout(volumeSendTimerRef.current);
        volumeSendTimerRef.current = null;
      }
      prevSpeakerPosMsRef.current = -1;
      nearEndRef.current = false;
      ignorePollUntilRef.current = 0;
      awaitingTrackPushRef.current = false;
      resetStuckRecovery();
      forceNewStreamRef.current = false;
      if (prevDevice) {
        void playerPause(prevDevice).catch(() => {});
      }
      if (isXiaoAiSupported()) {
        void XiaoAi.stopCastProxy().catch(() => {});
      }
      const musicState = useMusicStore.getState();
      const resumeUrl =
        (lastSpeakerTrackIdRef.current === currentTrackId
          ? lastSpeakerAudioUrlRef.current
          : null) || musicState.currentAudioUrl;
      if (resumeUrl) {
        // 直接用投放时已经拿到的直链接管本机播放：不再重新取链/强制刷新，
        // 只等本地解码器起播，切回本机基本即时。
        // 投放中若处于暂停，切回本机也只对齐进度不自动出声。
        musicState.requestLocalPlayback(resumeUrl, musicState.isPlaying);
      }
    }
  }, [castEnabled, selectedDeviceId]);

  // 4. 轮询音箱播放状态：同步音量、进度与自然播完自动切歌
  useEffect(() => {
    if (!castEnabled || !selectedDeviceId) return;

    let stopped = false;
    let timer: number | undefined;

    const poll = async () => {
      try {
        const status = await playerGetStatus(selectedDeviceId);
        if (stopped || !status || isPushingRef.current) return;

        const xiaoai = useXiaoAiStore.getState();
        if (!xiaoai.castEnabled) return;

        if (
          typeof status.volume === "number" &&
          Date.now() >= volumeHoldUntilRef.current &&
          !xiaoai.speakerMuted
        ) {
          xiaoai.setSpeakerVolume(status.volume);
        }

        // 已切歌但新曲目还没推到音箱：音箱此刻上报的仍是上一首的状态，
        // 不能用来同步进度或判定播完，否则会把刚切过去的下一首又跳掉
        if (awaitingTrackPushRef.current) return;

        const musicState = useMusicStore.getState();
        const posMs =
          typeof status.positionMs === "number" && status.positionMs >= 0
            ? status.positionMs
            : -1;
        const durMs =
          typeof status.durationMs === "number" && status.durationMs > 0
            ? status.durationMs
            : 0;
        const totalSec =
          musicState.duration ||
          (durMs > 0 ? streamBaseTimeRef.current + durMs / 1000 : 0);
        const speakerSec =
          posMs >= 0 ? streamBaseTimeRef.current + posMs / 1000 : -1;
        const now = Date.now();
        const elapsedSincePushMs = now - lastPushedAtRef.current;
        // 本次推流/seek 后的新流从 0 开始播放，位置不可能明显超过推流后经过的时间；
        // 超出（含请求耗时余量）说明上报的还是被替换掉的旧流状态
        const looksLikeCurrentStream =
          posMs >= 0 && posMs <= elapsedSincePushMs + SYNC_POSITION_SLACK_MS;

        const prevPosMs = prevSpeakerPosMsRef.current;
        const prevSpeakerSec =
          prevPosMs >= 0 ? streamBaseTimeRef.current + prevPosMs / 1000 : -1;

        // 音箱固件重载/自循环当前流时不会可靠上报 stopped，可能先短暂上报
        // paused/position=0，或直接以 position 从曲尾跳回 0 继续播。
        // prevSpeakerPosMsRef 只记录「可信的 playing 位置」，不能被中途的
        // paused/position=0 覆盖；只要看见从曲尾回跳到开头就按真正播完处理。
        // 拖到曲尾附近时裁剪流很短（剩余不足 5s），回跳幅度达不到 5s，
        // 所以回落到流开头附近同样算重播。
        const speakerRewound =
          posMs >= 0 &&
          prevPosMs >= 0 &&
          totalSec > 0 &&
          prevSpeakerSec >= totalSec - 8 &&
          posMs < prevPosMs - 1000 &&
          (prevPosMs - posMs > 5000 || posMs < 1500);

        // 非 MP3 的原生续播跳转：等音箱真正开始播放（position 前进）后再发，
        // 避免在缓冲阶段发送被固件忽略
        if (
          status.status === 1 &&
          posMs >= INITIAL_SYNC_MIN_POS_MS &&
          nativeSeekTargetMsRef.current !== null &&
          nativeSeekSentAtRef.current === 0
        ) {
          nativeSeekSentAtRef.current = Date.now();
          void playerSetPosition(
            selectedDeviceId,
            nativeSeekTargetMsRef.current
          ).catch(() => {});
        }

        // 推流/切歌/seek 后：等音箱真正开始出声（位置从流开头附近开始前进），
        // 再把本地时钟对齐到音箱位置并启动推进。缓冲期间本地进度/歌词保持冻结，
        // 否则歌词会比实际听到的声音领先好几秒（逐字歌词时最明显）。
        if (!castTimeSyncedRef.current) {
          if (now < ignorePollUntilRef.current) return;
          if (status.status !== 1) {
            const wantsPlayback =
              musicState.isPlaying &&
              !xiaoai.speakerMuted &&
              !xiaoai.speakerPausedByMute;
            if (wantsPlayback) {
              // 拖动到极靠近曲尾时裁剪流极短，固件播完可能直接停在 paused(0)，
              // 没机会进入起播同步：只有这种剩余不足几秒的流才按播完切下一首，
              // 剩余更长的流一直 paused 属于「没起播」，不能当成播完连环切歌
              const remainingSec =
                totalSec > 0 ? totalSec - streamBaseTimeRef.current : 0;
              const clippedToTail =
                streamBaseTimeRef.current > 0.005 &&
                totalSec > 0 &&
                remainingSec <= TAIL_STREAM_MAX_REMAINING_SEC;
              if (clippedToTail && elapsedSincePushMs > AUTO_NEXT_GRACE_MS) {
                handleSpeakerTrackEnded();
                return;
              }
              // 推流后音箱一直没起播（常见于音箱此前处于 paused，
              // play_music 只换了曲目没恢复播放）：先补发一次 play 唤醒
              const stuck = stuckRecoveryRef.current;
              if (stuck.nudgedAt === 0) {
                if (elapsedSincePushMs > STUCK_PAUSED_NUDGE_MS) {
                  stuck.nudgedAt = now;
                  logger.info(
                    "useXiaoAiCast",
                    `Speaker stayed status=${status.status} after push, nudging play`
                  );
                  void playerPlay(selectedDeviceId).catch(() => {});
                }
              } else if (now - stuck.nudgedAt > STUCK_PAUSED_REPUSH_MS) {
                if (stuck.repushCount < MAX_STUCK_REPUSH) {
                  stuck.repushCount += 1;
                  stuck.nudgedAt = now;
                  logger.warn(
                    "useXiaoAiCast",
                    `Speaker still status=${status.status} after play nudge, repushing stream (${stuck.repushCount}/${MAX_STUCK_REPUSH})`
                  );
                  void repushStuckStream(selectedDeviceId);
                } else if (!stuck.gaveUp) {
                  stuck.gaveUp = true;
                  logger.warn(
                    "useXiaoAiCast",
                    "Speaker still not playing after repush; stop auto recovery"
                  );
                }
              }
            }
            if (status.status === 2) xiaoai.setCastingState("paused");
            return;
          }
          if (posMs < 0) return;

          // 同步阶段同样要识别「播完后的重播」：裁剪流播完固件会从流开头重播，
          // 此时位置又回到开头附近，若把它当正常起播接受，就会回到拖拽位置再播一遍
          if (speakerRewound) {
            handleSpeakerTrackEnded();
            return;
          }
          // 已经过去的时间远超本次流的剩余时长，位置却还在流开头：
          // 只可能是流早就播完、固件正在重播
          if (
            streamBaseTimeRef.current > 0.005 &&
            totalSec > 0 &&
            elapsedSincePushMs >
              (totalSec - streamBaseTimeRef.current) * 1000 +
                AUTO_NEXT_GRACE_MS &&
            posMs <= INITIAL_SYNC_MAX_POS_MS
          ) {
            handleSpeakerTrackEnded();
            return;
          }
          // 同步阶段持续记录可信的播放位置，供上面的回跳判定使用
          if (looksLikeCurrentStream && posMs >= INITIAL_SYNC_MIN_POS_MS) {
            prevSpeakerPosMsRef.current = posMs;
          }

          const seekTarget = nativeSeekTargetMsRef.current;
          let accept = false;
          let syncThreshold = 0.12;
          if (seekTarget !== null) {
            const seekSentAt = nativeSeekSentAtRef.current;
            if (
              posMs >= INITIAL_SYNC_MIN_POS_MS &&
              posMs >= seekTarget - 1500
            ) {
              // 原生跳转已生效（位置落到目标附近或之后）：以音箱实际位置为准
              nativeSeekTargetMsRef.current = null;
              accept = true;
            } else if (
              seekSentAt > 0 &&
              now - seekSentAt > 1500 &&
              posMs >= INITIAL_SYNC_MIN_POS_MS
            ) {
              // 固件没执行跳转：让本地时钟对齐音箱实际位置（从头），
              // 绝不把进度/歌词留在旧位置造成声画错位
              nativeSeekTargetMsRef.current = null;
              accept = true;
              syncThreshold = 0.5;
            }
          } else {
            // 位置在流开头窗口内，或与推流后经过时间吻合（错过 2s 窗口的慢起播），
            // 都按正常起播接受；超过总时长说明是旧流残留，继续等
            const startedNormally =
              posMs >= INITIAL_SYNC_MIN_POS_MS &&
              (posMs <= INITIAL_SYNC_MAX_POS_MS || looksLikeCurrentStream) &&
              (totalSec <= 0 || speakerSec <= totalSec + 1);
            const syncTimedOut = elapsedSincePushMs > 15000;
            accept = startedNormally || syncTimedOut;
          }
          if (!accept) return;

          castTimeSyncedRef.current = true;
          prevSpeakerPosMsRef.current = posMs;
          seenPlayingOnSpeakerRef.current = true;
          nearEndRef.current = totalSec > 0 && speakerSec >= totalSec - 5;
          if (
            Math.abs(speakerSec - musicState.currentAudioTime) > syncThreshold
          ) {
            musicState.setAudioCurrentTime(speakerSec);
          }
          xiaoai.setCastingState("playing");
          return;
        }

        if (speakerRewound) {
          handleSpeakerTrackEnded();
          return;
        }

        if (posMs >= 0) {
          // 只有正在播放时的位置才作为「曲尾回跳」基准；暂停/重载瞬间的 0 不覆盖
          if (status.status === 1) {
            prevSpeakerPosMsRef.current = posMs;
          }
          if (
            speakerSec >= 0 &&
            Math.abs(speakerSec - musicState.currentAudioTime) >
              POSITION_RESYNC_THRESHOLD_SEC
          ) {
            musicState.setAudioCurrentTime(speakerSec);
          }
        }
        nearEndRef.current = totalSec > 0 && speakerSec >= totalSec - 5;

        // 仅在本地完全不知道总时长时，才用音箱上报值兜底；
        // 续播推的是裁剪后流，durationMs 是「剩余时长」，必须加回起点偏移，
        // 且绝不能覆盖本机音频/元数据已经给出的完整总时长。
        if (musicState.duration <= 0 && durMs > 0) {
          const fullDurSec = streamBaseTimeRef.current + durMs / 1000;
          if (fullDurSec > 0) musicState.setDuration(fullDurSec);
        }

        if (status.status === 1) {
          seenPlayingOnSpeakerRef.current = true;
          xiaoai.setCastingState("playing");
        } else if (status.status === 2) {
          xiaoai.setCastingState("paused");
        } else if (
          status.status === 0 &&
          seenPlayingOnSpeakerRef.current &&
          !isPushingRef.current &&
          Date.now() - lastPushedAtRef.current > AUTO_NEXT_GRACE_MS &&
          musicState.isPlaying
        ) {
          handleSpeakerTrackEnded();
        }
      } catch (err) {
        logger.warn("useXiaoAiCast", "Poll speaker status failed", err);
      }
    };

    const scheduleNext = () => {
      if (stopped) return;
      const interval = !castTimeSyncedRef.current
        ? INITIAL_SYNC_POLL_INTERVAL_MS
        : nearEndRef.current
          ? NEAR_END_POLL_INTERVAL_MS
          : STATUS_POLL_INTERVAL_MS;
      timer = window.setTimeout(() => {
        void poll().finally(scheduleNext);
      }, interval);
    };

    scheduleNext();

    return () => {
      stopped = true;
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [castEnabled, selectedDeviceId, pollResetSeq]);

  // 4.5 投放播放时本地平滑推进歌词/进度条时间（加载/切歌期间不推进，
  // 与音箱实际出声位置对齐前也不推进，避免新曲歌词领先缓冲中的声音）
  useEffect(() => {
    if (!castEnabled || !isPlaying || castingState !== "playing" || isLoading)
      return;

    let lastTick = Date.now();
    const timer = setInterval(() => {
      const now = Date.now();
      const dt = Math.min(2, Math.max(0, (now - lastTick) / 1000));
      lastTick = now;

      if (!castTimeSyncedRef.current) return;
      const ms = useMusicStore.getState();
      const next = ms.currentAudioTime + dt;
      if (ms.duration > 0 && next >= ms.duration) {
        ms.setAudioCurrentTime(ms.duration);
        return;
      }
      ms.setAudioCurrentTime(next);
    }, CAST_TICK_MS);

    return () => clearInterval(timer);
  }, [castEnabled, isPlaying, castingState, isLoading]);

  // 4.6 投放期间让手机音量键调音箱音量：原生拦截音量键并派发事件，
  // 网页层乐观更新音量条 + 防抖后发 `player_set_volume`；同时告诉原生开始/停止拦截
  useEffect(() => {
    if (!isXiaoAiSupported()) return;
    void XiaoAi.setVolumeKeyCapture({ enabled: castEnabled }).catch(() => {});
  }, [castEnabled]);

  useEffect(() => {
    const handleCastVolumeKey = (event: Event) => {
      const direction = (event as CustomEvent<{ direction?: number }>).detail
        ?.direction;
      if (direction !== 1 && direction !== -1) return;

      const store = useXiaoAiStore.getState();
      if (!store.castEnabled || !store.selectedDeviceId) return;
      const current = Math.round(store.speakerVolume ?? 40);
      // 音箱固件最低可听音量是 5（设 0~4 都会回到 5 且仍有声）：
      // 0 保留给 UI 的「静音」，由暂停音箱实现真正无声，不再出现减到 0 还有声音。
      const next =
        direction < 0
          ? current <= SPEAKER_MIN_AUDIBLE_VOLUME
            ? 0
            : Math.max(
                SPEAKER_MIN_AUDIBLE_VOLUME,
                current - SPEAKER_VOLUME_STEP
              )
          : current <= 0
            ? SPEAKER_MIN_AUDIBLE_VOLUME
            : Math.min(100, current + SPEAKER_VOLUME_STEP);
      if (next === current) return;

      const targetMuted = next <= 0;
      store.setSpeakerMuted(targetMuted);
      store.setSpeakerVolume(next);
      // 覆盖至少一个完整轮询周期（3s）：等音箱端音量真正生效前，旧状态别把音量条拉回去
      volumeHoldUntilRef.current = Date.now() + 4000;
      pendingVolumeRef.current = next;
      if (volumeSendTimerRef.current !== null) {
        window.clearTimeout(volumeSendTimerRef.current);
      }
      volumeSendTimerRef.current = window.setTimeout(() => {
        volumeSendTimerRef.current = null;
        pendingVolumeRef.current = null;
        const xiaoai = useXiaoAiStore.getState();
        const deviceId = xiaoai.selectedDeviceId;
        if (!deviceId || !xiaoai.castEnabled) return;
        void (async () => {
          try {
            if (targetMuted) {
              // 固件不能靠音量静音，暂停播放保证 0% 真正无声
              await playerPause(deviceId);
              const latest = useXiaoAiStore.getState();
              if (latest.selectedDeviceId === deviceId && latest.speakerMuted) {
                latest.setSpeakerPausedByMute(true);
                latest.setCastingState("paused");
              }
              return;
            }
            await playerSetVolume(deviceId, next);
            const latest = useXiaoAiStore.getState();
            if (
              latest.speakerPausedByMute &&
              useMusicStore.getState().isPlaying
            ) {
              latest.setSpeakerPausedByMute(false);
              await playerPlay(deviceId);
              if (useXiaoAiStore.getState().selectedDeviceId === deviceId) {
                useXiaoAiStore.getState().setCastingState("playing");
              }
            } else if (!useMusicStore.getState().isPlaying) {
              latest.setSpeakerPausedByMute(false);
            }
          } catch (err) {
            logger.warn(
              "useXiaoAiCast",
              "Hardware volume key sync failed",
              err
            );
            volumeHoldUntilRef.current = 0;
          }
        })();
      }, 120);
    };
    window.addEventListener("otter:cast-volume-key", handleCastVolumeKey);
    return () => {
      window.removeEventListener("otter:cast-volume-key", handleCastVolumeKey);
      if (volumeSendTimerRef.current !== null) {
        window.clearTimeout(volumeSendTimerRef.current);
        volumeSendTimerRef.current = null;
      }
    };
  }, []);

  // 5. 监听小爱音箱语音对话记录：支持「播放周杰伦的歌」「播放晴天」「下一首」等语音指令
  useEffect(() => {
    if (!hasAuth || !selectedDeviceId || !voiceCommandEnabled) return;

    let cancelled = false;
    let initialized = false;
    let lastHandledTime = 0;

    const handleVoiceQuery = async (queryText: string) => {
      const cmd = parseVoiceCommand(queryText);
      if (!cmd) return;

      logger.info("useXiaoAiCast", `Voice command received: ${queryText}`, cmd);
      const ms = useMusicStore.getState();

      switch (cmd.type) {
        case "next":
          if (ms.queue.length > 0) {
            ms.setCurrentIndexAndPlay((ms.currentIndex + 1) % ms.queue.length);
          }
          break;
        case "prev":
          if (ms.queue.length > 0) {
            ms.setCurrentIndexAndPlay(
              (ms.currentIndex - 1 + ms.queue.length) % ms.queue.length
            );
          }
          break;
        case "pause":
          ms.setIsPlaying(false);
          break;
        case "resume":
          ms.setIsPlaying(true);
          break;
        case "stop":
          ms.setIsPlaying(false);
          await playerStop(selectedDeviceId).catch(() => {});
          break;
        case "repeat_one":
          if (!ms.isRepeat) ms.toggleRepeat();
          break;
        case "repeat_all":
          if (ms.isRepeat) ms.toggleRepeat();
          if (ms.isShuffle) ms.toggleShuffle();
          break;
        case "shuffle":
          if (!ms.isShuffle) ms.toggleShuffle();
          break;
        case "play_query": {
          try {
            // 抢先打断小爱自带的语音回复/默认曲库，减少搜歌期间的冲突
            void playerStop(selectedDeviceId).catch(() => {});
            const res = await musicApi.search(cmd.query, "all", 1, 10);
            if (cancelled) return;
            const tracks = res.items ?? [];
            if (tracks.length === 0) {
              toast(`未找到「${cmd.query}」相关歌曲`);
              await textToSpeech(
                selectedDeviceId,
                `没有找到${cmd.query}`
              ).catch(() => {});
              return;
            }
            const xiaoai = useXiaoAiStore.getState();
            if (!xiaoai.castEnabled) {
              xiaoai.setCastEnabled(true);
            }
            // 标记未来 8 秒为语音点歌抢占窗口
            voicePreemptUntilRef.current = Date.now() + 8000;
            // 重置 pushKey 以确保即使同曲也重新推给音箱抢占播放
            lastPushedKeyRef.current = null;
            inFlightPushKeyRef.current = null;
            restartFromStartRef.current = false;
            ms.playContext(tracks, 0);
            ms.setIsPlaying(true);
            toast.success(`小爱语音点歌：${tracks[0].name}`);
          } catch (err) {
            logger.warn("useXiaoAiCast", "Voice search failed", err);
          }
          break;
        }
      }
    };

    const pollVoice = async () => {
      const store = useXiaoAiStore.getState();
      const dev = store.devices.find((d) => d.deviceID === selectedDeviceId);
      const records = await getConversations(
        selectedDeviceId,
        dev?.hardware ?? "",
        2
      );
      if (cancelled || records.length === 0) return;

      const latest = records[0];
      if (!initialized) {
        initialized = true;
        lastHandledTime = latest.time;
        return;
      }

      if (
        latest.time > lastHandledTime &&
        Date.now() - latest.time <= VOICE_MAX_AGE_MS
      ) {
        lastHandledTime = latest.time;
        await handleVoiceQuery(latest.query);
      }
    };

    void pollVoice();
    const timer = setInterval(() => {
      void pollVoice();
    }, VOICE_POLL_INTERVAL_MS);

    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [hasAuth, selectedDeviceId, voiceCommandEnabled]);
}
