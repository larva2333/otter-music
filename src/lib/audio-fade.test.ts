import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  AUDIO_DRAIN_MS,
  fadeOutAndPause,
  muteAndPause,
  restoreVolume,
  SWITCH_FADE_OUT_MS,
} from "@/lib/audio-fade";

type FakeAudio = HTMLAudioElement & { volume: number; paused: boolean };

/** 最小 audio 桩：只需要 volume / paused / pause()，不必真的解码音频 */
function makeAudio(volume = 1, paused = false): FakeAudio {
  return {
    volume,
    paused,
    pause() {
      (this as FakeAudio).paused = true;
    },
  } as unknown as FakeAudio;
}

describe("audio-fade", () => {
  beforeEach(() => {
    // performance.now 也要 fake：阶梯按真实经过时间算进度，否则推进假定时器时
    // 进度永远停在 0，测不到收尾分支
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("淡出按平方曲线压到 0 并等待排空窗口后再暂停，不在写 0 同帧硬截断", async () => {
    const audio = makeAudio(1, false);
    let settled = false;
    const done = fadeOutAndPause(audio).then(() => {
      settled = true;
    });

    vi.advanceTimersByTime(16);
    const mid = audio.volume;
    expect(mid).toBeGreaterThan(0);
    expect(mid).toBeLessThan(1);
    expect(audio.paused).toBe(false);

    // 第 8 个 tick（128ms）刚越过 120ms，volume 已归 0 但仍在等待排空静音帧，尚未 pause()
    vi.advanceTimersByTime(112);
    expect(audio.volume).toBe(0);
    expect(audio.paused).toBe(false);
    expect(settled).toBe(false);

    // 走完排空窗口后才真正 pause() 并 resolve
    vi.advanceTimersByTime(AUDIO_DRAIN_MS);
    await done;
    expect(audio.volume).toBe(0);
    expect(audio.paused).toBe(true);
    expect(settled).toBe(true);
  });

  it("主线程卡住导致 tick 被推迟时，先归零并等待排空窗口再暂停", async () => {
    const audio = makeAudio(1, false);
    const start = performance.now();
    const nowSpy = vi.spyOn(performance, "now").mockReturnValue(start);
    const done = fadeOutAndPause(audio);

    // 模拟切歌时主线程被阻塞 200ms 后第一次 tick 才醒来
    nowSpy.mockReturnValue(start + 200);
    vi.advanceTimersByTime(16);
    expect(audio.volume).toBe(0);
    expect(audio.paused).toBe(false);

    vi.advanceTimersByTime(AUDIO_DRAIN_MS);
    await done;
    expect(audio.paused).toBe(true);
    nowSpy.mockRestore();
  });

  it("已经暂停时直接把音量归零，不排空阶梯", async () => {
    const audio = makeAudio(0.8, true);

    await fadeOutAndPause(audio);

    expect(audio.volume).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("进行中再次调用 fadeOutAndPause 会复用当前收音过程，不拉长时长", async () => {
    const audio = makeAudio(1, false);

    const first = fadeOutAndPause(audio, SWITCH_FADE_OUT_MS);
    vi.advanceTimersByTime(32);
    const second = fadeOutAndPause(audio, SWITCH_FADE_OUT_MS);

    expect(second).toBe(first);

    vi.advanceTimersByTime(SWITCH_FADE_OUT_MS - 32 + AUDIO_DRAIN_MS);
    await second;
    expect(audio.volume).toBe(0);
    expect(audio.paused).toBe(true);
  });

  it("muteAndPause 同步静音并在排空窗口后暂停", async () => {
    const audio = makeAudio(0.65, false);

    const done = muteAndPause(audio);
    expect(audio.volume).toBe(0);
    expect(audio.paused).toBe(false);

    vi.advanceTimersByTime(AUDIO_DRAIN_MS);
    await done;
    expect(audio.paused).toBe(true);
  });

  it("restoreVolume 作废进行中的淡出与排空，旧阶梯不会再压低音量或暂停", async () => {
    const audio = makeAudio(1, false);
    let settled = false;
    const done = fadeOutAndPause(audio).then(() => {
      settled = true;
    });

    vi.advanceTimersByTime(16);
    expect(audio.volume).toBeLessThan(1);

    // 用户立刻又点播放：先恢复音量，再起播
    restoreVolume(audio, 1);
    expect(audio.volume).toBe(1);
    await done;
    expect(settled).toBe(true);

    // 旧阶梯醒来时 token 已失效，不能把音量再压回去或调 pause()
    vi.advanceTimersByTime(300);
    expect(audio.volume).toBe(1);
    expect(audio.paused).toBe(false);
  });
});
