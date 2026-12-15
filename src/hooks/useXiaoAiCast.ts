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
  playerSetPosition,
  playerStop,
  prepareCastUrl,
  textToSpeech,
} from "@/lib/xiaoai/mina-client";
import { parseVoiceCommand } from "@/lib/xiaoai/voice-commands";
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
    const res = await XiaoAi.probeStreamUrl({ url });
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
const VOICE_POLL_INTERVAL_MS = 2500;
const VOICE_MAX_AGE_MS = 25000;
const AUTO_NEXT_GRACE_MS = 5000;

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
  const lastPushedTrackIdRef = useRef<string | undefined>(undefined);
  const lastSpeakerAudioUrlRef = useRef<string | null>(null);
  const streamBaseTimeRef = useRef<number>(0);
  const lastPushedAtRef = useRef<number>(0);
  const seenPlayingOnSpeakerRef = useRef(false);
  const isPushingRef = useRef(false);
  const prevCastEnabledRef = useRef(false);
  const prevDeviceIdRef = useRef<string | null>(null);
  const prevIsPlayingRef = useRef(isPlaying);
  /** 语音点歌触发的推流窗口：需先打断小爱默认回复，再推流与二次确认 */
  const voicePreemptUntilRef = useRef<number>(0);
  const [pushSeq, setPushSeq] = useState(0);

  // 1. 推流：开启投放、切歌完成（!isLoading）或切换音箱时推送音频 URL 到小爱音箱
  useEffect(() => {
    if (!castEnabled || !selectedDeviceId || !currentAudioUrl || isLoading) {
      return;
    }

    const pushKey = `${selectedDeviceId}::${currentTrackId ?? ""}::${currentAudioUrl}`;
    if (lastPushedKeyRef.current === pushKey) {
      return;
    }

    let cancelled = false;
    const isSameTrackResume =
      lastPushedTrackIdRef.current === undefined ||
      lastPushedTrackIdRef.current === currentTrackId;
    const prePushTime = useMusicStore.getState().currentAudioTime || 0;
    const shouldResumeAtTime = isSameTrackResume && prePushTime > 2;

    lastPushedKeyRef.current = pushKey;
    lastPushedTrackIdRef.current = currentTrackId;
    isPushingRef.current = true;
    seenPlayingOnSpeakerRef.current = false;
    lastPushedAtRef.current = Date.now();

    const probeMetadataDuration = (url: string) => {
      if (useMusicStore.getState().duration > 0) return;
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

        probeMetadataDuration(speakerAudioUrl);
        const totalSec = useMusicStore.getState().duration || 0;
        const startRatio =
          shouldResumeAtTime && totalSec > 10
            ? Math.min(0.98, Math.max(0, prePushTime / totalSec))
            : 0;
        streamBaseTimeRef.current = startRatio > 0.005 ? prePushTime : 0;
        const castUrl = await prepareCastUrl(
          speakerAudioUrl,
          proxyAllStreams,
          startRatio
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

        // 非代理偏移（比如 B 站/M4A 或未知总时长）兜底试发原生位置跳转
        if (shouldResumeAtTime && startRatio <= 0.005) {
          setTimeout(() => {
            if (cancelled) return;
            void playerSetPosition(
              selectedDeviceId,
              Math.round(prePushTime * 1000)
            ).catch((err) => {
              logger.warn(
                "useXiaoAiCast",
                "Resume position on speaker failed",
                err
              );
            });
          }, 900);
        }

        // 尽早拉取一次音箱播放详情以获取总时长（用于通知栏 / 灵动岛进度同步）
        setTimeout(() => {
          if (cancelled) return;
          void playerGetStatus(selectedDeviceId)
            .then((st) => {
              if (cancelled || !st) return;
              if (typeof st.durationMs === "number" && st.durationMs > 0) {
                useMusicStore.getState().setDuration(st.durationMs / 1000);
              }
            })
            .catch(() => {});
        }, 1200);
      } catch (err) {
        if (cancelled) return;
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
          const staleOrNeverPlayed =
            !seenPlayingOnSpeakerRef.current ||
            Date.now() - lastPushedAtRef.current > 10 * 60 * 1000;
          if (staleOrNeverPlayed) {
            lastPushedKeyRef.current = null;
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
    const targetSec = seekTargetTime;
    useMusicStore.getState().clearSeekTargetTime();

    const speakerUrl = lastSpeakerAudioUrlRef.current || currentAudioUrl;
    const totalSec = useMusicStore.getState().duration || 0;
    const store = useXiaoAiStore.getState();
    const activeDevice = store.devices.find(
      (d) => d.deviceID === selectedDeviceId
    );

    if (speakerUrl && totalSec > 10) {
      const ratio = Math.min(0.98, Math.max(0, targetSec / totalSec));
      isPushingRef.current = true;
      streamBaseTimeRef.current = targetSec;
      lastPushedAtRef.current = Date.now();
      seenPlayingOnSpeakerRef.current = false;
      void (async () => {
        try {
          const castUrl = await prepareCastUrl(
            speakerUrl,
            proxyAllStreams,
            ratio
          );
          await playByUrl(
            selectedDeviceId,
            castUrl,
            activeDevice?.hardware,
            useXiaoAiStore.getState().compatibilityMap[selectedDeviceId]
          );
          lastPushedAtRef.current = Date.now();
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
    proxyAllStreams,
  ]);

  // 3. 关闭投放时暂停音箱并清理推流记录
  useEffect(() => {
    const wasEnabled = prevCastEnabledRef.current;
    const prevDevice = prevDeviceIdRef.current;
    prevCastEnabledRef.current = castEnabled;
    prevDeviceIdRef.current = selectedDeviceId;

    if (wasEnabled && !castEnabled) {
      lastPushedKeyRef.current = null;
      seenPlayingOnSpeakerRef.current = false;
      if (prevDevice) {
        void playerPause(prevDevice).catch(() => {});
      }
      if (isXiaoAiSupported()) {
        void XiaoAi.stopCastProxy().catch(() => {});
      }
      const musicState = useMusicStore.getState();
      if (musicState.isPlaying && musicState.currentAudioUrl) {
        musicState.incrementUrlRecoveryKey();
      }
    }
  }, [castEnabled, selectedDeviceId]);

  // 4. 轮询音箱播放状态：同步音量、进度与自然播完自动切歌
  useEffect(() => {
    if (!castEnabled || !selectedDeviceId) return;

    const poll = async () => {
      try {
        const status = await playerGetStatus(selectedDeviceId);
        if (!status) return;

        const xiaoai = useXiaoAiStore.getState();
        if (!xiaoai.castEnabled) return;

        if (typeof status.volume === "number") {
          xiaoai.setSpeakerVolume(status.volume);
        }

        const musicState = useMusicStore.getState();
        if (typeof status.positionMs === "number" && status.positionMs > 0) {
          const speakerSec =
            streamBaseTimeRef.current + status.positionMs / 1000;
          if (Math.abs(speakerSec - musicState.currentAudioTime) > 3) {
            musicState.setAudioCurrentTime(speakerSec);
          }
        }
        if (
          streamBaseTimeRef.current <= 0 &&
          typeof status.durationMs === "number" &&
          status.durationMs > 0
        ) {
          musicState.setDuration(status.durationMs / 1000);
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
          seenPlayingOnSpeakerRef.current = false;
          if (musicState.isRepeat) {
            // 单曲循环：重置推流 key 触发重推当前曲目
            lastPushedKeyRef.current = null;
            musicState.incrementUrlRecoveryKey();
          } else if (musicState.queue.length > 0) {
            musicState.setCurrentIndexAndPlay(
              (musicState.currentIndex + 1) % musicState.queue.length
            );
          }
        }
      } catch (err) {
        logger.warn("useXiaoAiCast", "Poll speaker status failed", err);
      }
    };

    const timer = setInterval(() => {
      void poll();
    }, STATUS_POLL_INTERVAL_MS);

    return () => clearInterval(timer);
  }, [castEnabled, selectedDeviceId]);

  // 4.5 投放播放时本地每 500ms 平滑推进歌词/进度条时间
  useEffect(() => {
    if (!castEnabled || !isPlaying || castingState !== "playing") return;

    let lastTick = Date.now();
    const timer = setInterval(() => {
      const now = Date.now();
      const dt = Math.min(2, Math.max(0, (now - lastTick) / 1000));
      lastTick = now;

      const ms = useMusicStore.getState();
      const next = ms.currentAudioTime + dt;
      if (ms.duration > 0 && next >= ms.duration) {
        ms.setAudioCurrentTime(ms.duration);
        return;
      }
      ms.setAudioCurrentTime(next);
    }, 500);

    return () => clearInterval(timer);
  }, [castEnabled, isPlaying, castingState]);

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
