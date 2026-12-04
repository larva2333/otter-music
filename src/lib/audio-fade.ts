/**
 * 切歌 / 暂停前的音频淡出与音量恢复。
 *
 * 直接 `pause()` + 清空 `src` 换流在 Android WebView 上有两个听感问题：
 * 1. 解码器被硬截断，输出一声短促的爆音（pop）；
 * 2. 系统音频通路里还压着几十毫秒的残留缓冲，听感就是「上一首的杂音尾音」。
 * 连续横滑切歌时这两下会连着出现好几次，非常刺耳。
 *
 * 所以打断播放前先用平方曲线将 volume 压到 0，再留出一段极短的静音排空窗口
 * （AUDIO_DRAIN_MS，让音频渲染管线把静音帧送进系统缓冲）后才调用 `pause()`。
 * 音量会停在 0，恢复播放的一侧必须调 `restoreVolume` 把它**同步**写回目标值 ——
 * 起播前不插任何定时器，因为切歌那一刻主线程会被封面重建 / 歌词重算阻塞几百毫秒
 * （真机实测 560ms），延后恢复的写法会让音乐开头静音半秒。
 *
 * 阶梯按真实经过时间算进度，不是「每 16ms 走一步」：主线程卡住时串行的定时器
 * 全被推迟，下一次 tick 直接对齐到该到的音量。
 * 也不用 requestAnimationFrame：锁屏或切到后台时 rAF 会被完全暂停，
 * 阶梯会停在中间音量上（轻则半音量播放，重则整首歌静音）。
 */

/** 暂停淡出总时长：平滑收音且不显拖沓 */
export const PAUSE_FADE_OUT_MS = 120;
/** 切歌淡出总时长：短促收音，可与异步取链并行 */
export const SWITCH_FADE_OUT_MS = 80;
/** 阶梯刷新间隔 */
const FADE_STEP_MS = 16;
/**
 * 写 `volume = 0` 后等待系统音频管线输出静音帧的排空时长（ms）。
 * 绝不在写 `volume = 0` 的同一同步帧内立刻 `pause()` 或清空 `src`，
 * 否则 AudioTrack 里尚未被静音增益覆盖的残留缓冲仍会被硬截断出爆音。
 */
export const AUDIO_DRAIN_MS = 28;

type FadePhase = "idle" | "fading" | "draining";

interface FadeSlot {
  token: number;
  phase: FadePhase;
  donePromise: Promise<void> | null;
  resolveDone: (() => void) | null;
}

/** 每个 audio 元素一条阶梯：新的淡出/恢复换 token，旧的自己退出 */
const slots = new WeakMap<HTMLAudioElement, FadeSlot>();

function getOrCreateSlot(audio: HTMLAudioElement): FadeSlot {
  let slot = slots.get(audio);
  if (!slot) {
    slot = {
      token: 0,
      phase: "idle",
      donePromise: null,
      resolveDone: null,
    };
    slots.set(audio, slot);
  }
  return slot;
}

function finishSlot(slot: FadeSlot): void {
  slot.phase = "idle";
  const resolve = slot.resolveDone;
  slot.resolveDone = null;
  slot.donePromise = null;
  resolve?.();
}

/**
 * 作废该元素上进行中的阶梯，返回新的 token。
 *
 * 任何「直接写 volume」的动作都必须先调它，否则进行中的阶梯会在下一次 tick
 * 按自己的进度把音量覆盖回去：暂停时淡出没走完就恢复播放，旧的淡出阶梯
 * 会把音量继续往下压，听起来就是「点了播放没声音，几百毫秒后突然出声」。
 */
function beginFade(audio: HTMLAudioElement): { slot: FadeSlot; token: number } {
  const slot = getOrCreateSlot(audio);
  slot.token += 1;
  finishSlot(slot);
  return { slot, token: slot.token };
}

function now(): number {
  return typeof performance !== "undefined" && performance.now
    ? performance.now()
    : Date.now();
}

function scheduleDrainPause(
  audio: HTMLAudioElement,
  slot: FadeSlot,
  token: number
): Promise<void> {
  slot.phase = "draining";
  audio.volume = 0;

  if (!slot.donePromise) {
    slot.donePromise = new Promise<void>((resolve) => {
      slot.resolveDone = resolve;
    });
  }
  const done = slot.donePromise;

  window.setTimeout(() => {
    if (slot.token !== token) return;
    audio.volume = 0;
    if (!audio.paused) audio.pause();
    finishSlot(slot);
  }, AUDIO_DRAIN_MS);

  return done;
}

/**
 * 立刻静音并排空一帧后暂停，不走渐变淡出。
 *
 * 适用于切音质等需要立即压低当前流、但又不能在同一同步帧硬截断解码器的场景。
 * 写 `volume = 0` 是同步生效的（音频管线里的增益），随后等待 `AUDIO_DRAIN_MS`
 * 让系统缓冲刷出静音帧再 `pause()`，返回的 Promise 可供换 `src` 前 await。
 */
export function muteAndPause(audio: HTMLAudioElement | null): Promise<void> {
  if (!audio) return Promise.resolve();

  const existing = slots.get(audio);
  if (audio.paused) {
    beginFade(audio);
    audio.volume = 0;
    return Promise.resolve();
  }

  // 若已在静音排空中，直接复用当前排空 Promise，避免重复推迟 pause
  if (existing?.phase === "draining" && existing.donePromise) {
    return existing.donePromise;
  }

  const { slot, token } = beginFade(audio);
  return scheduleDrainPause(audio, slot, token);
}

/**
 * 平方曲线淡出到 0，并等待音频管线排空静音帧后暂停。
 *
 * 返回的 Promise 在暂停彻底落定后 resolve：
 * - 暂停按钮等不需要等待的场景可直接忽略返回值（fire-and-forget）；
 * - 切歌流程可与取链并行启动，仅在真正改写 `audio.src` 前 await，兼顾顺滑收音与切歌响应。
 */
export function fadeOutAndPause(
  audio: HTMLAudioElement | null,
  durationMs = PAUSE_FADE_OUT_MS
): Promise<void> {
  if (!audio) return Promise.resolve();

  // 已经停了（连续切歌的第二、三次会走到这里）：直接把音量归零即可，
  // 没必要再排一轮空的阶梯
  if (audio.paused) {
    beginFade(audio);
    audio.volume = 0;
    return Promise.resolve();
  }

  // 已经在淡出或静音排空中（例如连续快速切歌 / 暂停后立刻切歌）：
  // 复用当前收音过程，不重置计时拉长延迟
  const existing = slots.get(audio);
  if (
    existing &&
    (existing.phase === "fading" || existing.phase === "draining") &&
    existing.donePromise
  ) {
    return existing.donePromise;
  }

  const start = audio.volume;
  if (start <= 0 || durationMs <= 0) {
    const { slot, token } = beginFade(audio);
    return scheduleDrainPause(audio, slot, token);
  }

  const { slot, token } = beginFade(audio);
  slot.phase = "fading";
  slot.donePromise = new Promise<void>((resolve) => {
    slot.resolveDone = resolve;
  });
  const done = slot.donePromise;
  const startedAt = now();

  const tick = () => {
    if (slot.token !== token) return;
    const progress = Math.min(1, (now() - startedAt) / durationMs);
    if (progress >= 1) {
      // 先压到 0 并等待排空窗口后再 pause，避免同一帧硬截断产生爆音
      scheduleDrainPause(audio, slot, token);
      return;
    }
    // 平方衰减曲线贴合人耳对数响度感知，收音更柔和自然
    const remaining = 1 - progress;
    audio.volume = start * remaining * remaining;
    window.setTimeout(tick, FADE_STEP_MS);
  };

  window.setTimeout(tick, FADE_STEP_MS);
  return done;
}

/**
 * 恢复播放前把音量同步写回目标值，并作废可能还在跑的淡出/排空阶梯。
 *
 * 必须在 `audio.play()` **之前**同步调用：起播的第一个采样就该是正常音量，
 * 任何 setTimeout/rAF 延迟都会让用户听到「前奏被吞掉半秒」。
 * 起播时音量从 0 阶跃到目标值不会爆音——爆音来自波形被截断，不是增益跳变。
 */
export function restoreVolume(
  audio: HTMLAudioElement | null,
  volume: number
): void {
  if (!audio) return;
  beginFade(audio);
  audio.volume = volume;
}
