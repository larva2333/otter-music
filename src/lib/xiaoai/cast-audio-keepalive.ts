/**
 * 投放小爱音箱期间的 WebView 渲染器保活工具：
 * 实机抓包已证实 Android Chromium WebView 对后台 WebAudio（AudioContext）会在约 60 秒后
 * 主动调用 AAudioStream_requestStop 并冻结整个页面 JS 事件循环；只有真正播放中的
 * `<audio>`（HTMLMediaElement）才会注册进 Chromium MediaWebContentsObserver，
 * 从而彻底豁免后台 60 秒冻结，同时让 MIUI ProcessManager 保留音频活跃白名单。
 *
 * 为实现物理零听感、又绕过 Chromium 全零静音检测阈值，在内存中构造一段 5 秒 8kHz
 * 16-bit PCM 的 20Hz 超低幅值（±16 ≈ -66dB）循环 WAV，使用独立游离 `Audio` 元素播放，
 * 避免干扰主播放器的 `audioRef` 事件（ended/timeupdate/durationchange）。
 */

interface CastAudioKeepAliveSession {
  audio: HTMLAudioElement;
  dispose: () => void;
}

let activeSession: CastAudioKeepAliveSession | null = null;
let cachedKeepAliveWavDataUrl: string | null = null;

function buildInaudibleWavDataUrl(): string {
  if (cachedKeepAliveWavDataUrl) return cachedKeepAliveWavDataUrl;

  const sampleRate = 8000;
  const durationSec = 5;
  const sampleCount = sampleRate * durationSec;
  const dataSize = sampleCount * 2;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);

  const writeAscii = (offset: number, text: string) => {
    for (let i = 0; i < text.length; i++) {
      view.setUint8(offset + i, text.charCodeAt(i));
    }
  };

  writeAscii(0, "RIFF");
  view.setUint32(4, 36 + dataSize, true);
  writeAscii(8, "WAVE");
  writeAscii(12, "fmt ");
  view.setUint32(16, 16, true); // PCM chunk size
  view.setUint16(20, 1, true); // PCM format
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true); // byte rate
  view.setUint16(32, 2, true); // block align
  view.setUint16(34, 16, true); // bits per sample
  writeAscii(36, "data");
  view.setUint32(40, dataSize, true);

  // 20Hz 整周期正弦波，振幅 ±16（约 -66dB），手机扬声器物理不可听见但非全零
  const twoPiFreq = 2 * Math.PI * 20;
  for (let i = 0; i < sampleCount; i++) {
    const sample = Math.round(Math.sin((twoPiFreq * i) / sampleRate) * 16);
    view.setInt16(44 + i * 2, sample, true);
  }

  const bytes = new Uint8Array(buffer);
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  cachedKeepAliveWavDataUrl = `data:audio/wav;base64,${btoa(binary)}`;
  return cachedKeepAliveWavDataUrl;
}

export function startCastAudioKeepAlive(): boolean {
  if (activeSession) return true;
  if (typeof window === "undefined" || typeof Audio === "undefined") {
    return false;
  }

  try {
    const audio = new Audio(buildInaudibleWavDataUrl());
    audio.loop = true;
    audio.volume = 1;
    audio.preload = "auto";

    const playPromise = audio.play();
    if (playPromise && typeof playPromise.catch === "function") {
      void playPromise.catch(() => {});
    }

    activeSession = {
      audio,
      dispose: () => {
        try {
          audio.pause();
        } catch {
          // 忽略暂停异常
        }
        try {
          audio.removeAttribute("src");
          audio.load();
        } catch {
          // 忽略卸载异常
        }
      },
    };
    return true;
  } catch {
    return false;
  }
}

export function stopCastAudioKeepAlive(): void {
  if (!activeSession) return;
  const session = activeSession;
  activeSession = null;
  session.dispose();
}

export function isCastAudioKeepAliveRunning(): boolean {
  return activeSession !== null;
}
