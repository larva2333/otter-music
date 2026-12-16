import { afterEach, describe, expect, it, vi } from "vitest";
import {
  isCastAudioKeepAliveRunning,
  startCastAudioKeepAlive,
  stopCastAudioKeepAlive,
} from "./cast-audio-keepalive";

describe("cast-audio-keepalive", () => {
  afterEach(() => {
    stopCastAudioKeepAlive();
    vi.unstubAllGlobals();
  });

  it("safely returns false when Audio constructor is unavailable", () => {
    vi.stubGlobal("Audio", undefined);
    expect(startCastAudioKeepAlive()).toBe(false);
    expect(isCastAudioKeepAliveRunning()).toBe(false);
  });

  it("plays a looping inaudible WAV Audio element and releases on stop", () => {
    const playMock = vi.fn().mockResolvedValue(undefined);
    const pauseMock = vi.fn();
    const loadMock = vi.fn();
    const removeAttributeMock = vi.fn();
    let capturedSrc = "";

    const fakeAudio = {
      loop: false,
      volume: 0,
      preload: "",
      play: playMock,
      pause: pauseMock,
      load: loadMock,
      removeAttribute: removeAttributeMock,
    };

    const AudioMock = vi.fn(function MockAudio(src?: string) {
      capturedSrc = src ?? "";
      return fakeAudio;
    });
    vi.stubGlobal("Audio", AudioMock);

    expect(startCastAudioKeepAlive()).toBe(true);
    expect(isCastAudioKeepAliveRunning()).toBe(true);
    expect(capturedSrc.startsWith("data:audio/wav;base64,")).toBe(true);
    expect(fakeAudio.loop).toBe(true);
    expect(fakeAudio.volume).toBe(1);
    expect(playMock).toHaveBeenCalledTimes(1);

    stopCastAudioKeepAlive();
    expect(isCastAudioKeepAliveRunning()).toBe(false);
    expect(pauseMock).toHaveBeenCalledTimes(1);
    expect(removeAttributeMock).toHaveBeenCalledWith("src");
    expect(loadMock).toHaveBeenCalledTimes(1);
  });
});
