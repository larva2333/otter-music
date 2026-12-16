import { create } from "zustand";
import { persist } from "zustand/middleware";
import { storeKey } from "./store-keys";

export interface XiaoAiDevice {
  deviceID: string;
  name: string;
  alias?: string;
  hardware: string;
  mac?: string;
  presence?: string;
  serialNumber?: string;
  miotDID?: string;
  capabilities?: Record<string, number | boolean>;
}

export interface XiaoAiAuth {
  userId: string;
  serviceToken: string;
  passToken?: string;
  deviceId?: string;
  nickname?: string;
  avatarUrl?: string;
}

export type XiaoAiCastingState =
  | "idle"
  | "connecting"
  | "playing"
  | "paused"
  | "error";

interface XiaoAiState {
  auth: XiaoAiAuth | null;
  devices: XiaoAiDevice[];
  selectedDeviceId: string | null;
  /** 按设备 ID 强制走 player_play_music 兼容接口 */
  compatibilityMap: Record<string, boolean>;
  /** 是否将所有音频流（包括公网直链）都经手机局域网中转给音箱 */
  proxyAllStreams: boolean;
  /** 是否监听小爱语音指令（如「播放周杰伦的歌」「播放晴天」） */
  voiceCommandEnabled: boolean;
  /** 运行时状态：当前是否正在投放到小爱音箱 */
  castEnabled: boolean;
  castingState: XiaoAiCastingState;
  speakerVolume: number | null;
  /** UI 音量 0（静音）：音箱固件最低可听音量是 5，0 通过暂停音箱实现 */
  speakerMuted: boolean;
  /** 音箱是否正因「音量 0 静音」而暂停：加回音量/切回播放时用于恢复 */
  speakerPausedByMute: boolean;
  lastError: string | null;
}

interface XiaoAiActions {
  setAuth: (auth: XiaoAiAuth | null) => void;
  setProfile: (profile: { nickname?: string; avatarUrl?: string }) => void;
  logout: () => void;
  setDevices: (devices: XiaoAiDevice[]) => void;
  setSelectedDeviceId: (deviceId: string | null) => void;
  setDeviceCompatibility: (deviceId: string, useMusicApi: boolean) => void;
  setProxyAllStreams: (enabled: boolean) => void;
  setVoiceCommandEnabled: (enabled: boolean) => void;
  setCastEnabled: (enabled: boolean) => void;
  setCastingState: (state: XiaoAiCastingState) => void;
  setSpeakerVolume: (volume: number | null) => void;
  setSpeakerMuted: (muted: boolean) => void;
  setSpeakerPausedByMute: (paused: boolean) => void;
  setLastError: (error: string | null) => void;
}

export const useXiaoAiStore = create<XiaoAiState & XiaoAiActions>()(
  persist(
    (set) => ({
      auth: null,
      devices: [],
      selectedDeviceId: null,
      compatibilityMap: {},
      proxyAllStreams: false,
      voiceCommandEnabled: true,
      castEnabled: false,
      castingState: "idle",
      speakerVolume: null,
      speakerMuted: false,
      speakerPausedByMute: false,
      lastError: null,

      setAuth: (auth) =>
        set((state) => ({
          auth:
            auth && state.auth && state.auth.userId === auth.userId
              ? {
                  ...auth,
                  nickname: auth.nickname ?? state.auth.nickname,
                  avatarUrl: auth.avatarUrl ?? state.auth.avatarUrl,
                }
              : auth,
          lastError: null,
        })),
      setProfile: (profile) =>
        set((state) => {
          if (!state.auth) return state;
          return {
            auth: {
              ...state.auth,
              ...(profile.nickname ? { nickname: profile.nickname } : {}),
              ...(profile.avatarUrl ? { avatarUrl: profile.avatarUrl } : {}),
            },
          };
        }),
      logout: () =>
        set({
          auth: null,
          devices: [],
          selectedDeviceId: null,
          castEnabled: false,
          castingState: "idle",
          speakerVolume: null,
          speakerMuted: false,
          speakerPausedByMute: false,
          lastError: null,
        }),
      setDevices: (devices) =>
        set((state) => {
          const validSelection =
            state.selectedDeviceId &&
            devices.some((d) => d.deviceID === state.selectedDeviceId);
          return {
            devices,
            selectedDeviceId: validSelection
              ? state.selectedDeviceId
              : (devices[0]?.deviceID ?? null),
          };
        }),
      setSelectedDeviceId: (selectedDeviceId) => set({ selectedDeviceId }),
      setDeviceCompatibility: (deviceId, useMusicApi) =>
        set((state) => ({
          compatibilityMap: {
            ...state.compatibilityMap,
            [deviceId]: useMusicApi,
          },
        })),
      setProxyAllStreams: (proxyAllStreams) => set({ proxyAllStreams }),
      setVoiceCommandEnabled: (voiceCommandEnabled) =>
        set({ voiceCommandEnabled }),
      setCastEnabled: (castEnabled) =>
        set((state) => ({
          castEnabled,
          castingState: castEnabled ? state.castingState : "idle",
          lastError: castEnabled ? state.lastError : null,
          ...(castEnabled
            ? {}
            : { speakerMuted: false, speakerPausedByMute: false }),
        })),
      setCastingState: (castingState) => set({ castingState }),
      setSpeakerVolume: (speakerVolume) => set({ speakerVolume }),
      setSpeakerMuted: (speakerMuted) => set({ speakerMuted }),
      setSpeakerPausedByMute: (speakerPausedByMute) =>
        set({ speakerPausedByMute }),
      setLastError: (lastError) => set({ lastError }),
    }),
    {
      name: storeKey.XiaoAiStore,
      partialize: (state) => ({
        auth: state.auth,
        devices: state.devices,
        selectedDeviceId: state.selectedDeviceId,
        compatibilityMap: state.compatibilityMap,
        proxyAllStreams: state.proxyAllStreams,
        voiceCommandEnabled: state.voiceCommandEnabled,
      }),
    }
  )
);
