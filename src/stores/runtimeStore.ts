import { create } from 'zustand';
import type {
  ConnectionStatus,
  DebugLogEntry,
  DeviceInfo,
  PlaybackManifest,
  PlaybackState,
  SyncState,
} from '../shared/types';
import { createId } from '../shared/createId';
import { DEFAULT_VOLUME, clampDisplayVolume } from '../lib/displayVolumePrefs';
import { runtimeConfig } from '../config/runtime';
import { isHttpUrl, toLedPlayableSrc } from '../services/playbackSrc';

/** BrightAuthor-style: never HTTPS VOD on-device (no on-demand). Local SD / file:// OK. */
function sanitizeDisplaySrc(src: string | null | undefined): string | null {
  if (!src) return null;
  if (runtimeConfig.isSimulator) return src;
  if (isHttpUrl(src)) return null;
  return src;
}

function sanitizeFallbackSrc(src: string | null | undefined): string | null {
  if (!src) return null;
  if (runtimeConfig.isSimulator) return src;
  // LED bridge only accepts SD:/ pool or .mp4 — drop HTTPS always on device.
  return toLedPlayableSrc(src) || null;
}
interface RuntimeStoreState {
  deviceInfo: DeviceInfo | null;
  connectionStatus: ConnectionStatus;
  syncState: SyncState;
  playbackState: PlaybackState;
  playbackRestricted: boolean;
  lastHeartbeatAt: string | null;
  heartbeatOk: boolean;
  startedAt: number;
  debugLogs: DebugLogEntry[];
  displayVideoSrc: string | null;
  displayPlaybackMeta: {
    screenKey: string;
    mediaVersionId: string | null;
    title: string | null;
    /** Local SD fallback for LED (never HTTPS on device). Simulator may use remote URL. */
    fallbackSrc: string | null;
  } | null;
  displayPaused: boolean;
  displayMuted: boolean;
  displayVolume: number;
  displayRestartNonce: number;
  displayVideoLoop: boolean;
  /** Fired when a non-looping display video reaches ended (touch Full Program). */
  displayVideoEndedHandler: (() => void) | null;
  simulatorSessionActive: boolean;
  pendingRoute: string | null;
  /** On-device startup lines shown until pairing UI is ready */
  bootLines: string[];
  setDeviceInfo: (info: DeviceInfo) => void;
  setSimulatorSession: (payload: { active: boolean; pendingRoute?: string | null }) => void;
  setConnectionStatus: (status: ConnectionStatus) => void;
  setSyncState: (partial: Partial<SyncState>) => void;
  setPlaybackManifest: (manifest: PlaybackManifest | null) => void;
  setPlaybackRestricted: (restricted: boolean) => void;
  setDisplayVideoSrc: (
    src: string | null,
    meta?: {
      screenKey?: string;
      mediaVersionId?: string | null;
      title?: string | null;
      fallbackSrc?: string | null;
    } | null,
  ) => void;
  resetDisplayControls: () => void;
  toggleDisplayPaused: () => void;
  toggleDisplayMuted: () => void;
  setDisplayMuted: (muted: boolean) => void;
  setDisplayVolume: (volume: number) => void;
  setDisplayVideoLoop: (loop: boolean) => void;
  setDisplayPaused: (paused: boolean) => void;
  setDisplayVideoEndedHandler: (handler: (() => void) | null) => void;
  restartDisplayVideo: () => void;
  ensureDisplayRestartNonceAtLeast: (minimum: number) => void;
  setPlaybackPlaying: (isPlaying: boolean) => void;
  setHeartbeat: (payload: { at: string; ok: boolean }) => void;
  pushDebugLog: (entry: Omit<DebugLogEntry, 'id' | 'timestamp'>) => void;
  pushBootLine: (line: string) => void;
  clearDebugLogs: () => void;
}

const emptySync: SyncState = {
  lastCheckAt: null,
  lastSyncAt: null,
  syncJobId: null,
  configVersion: null,
  manifestVersion: null,
  syncRequired: false,
  inProgress: false,
  error: null,
  runtimePhase: 'unpaired',
  credentialsFetching: false,
  credentialsError: null,
};

const emptyPlayback: PlaybackState = {
  manifest: null,
  currentScreenId: null,
  currentVideo: null,
  isPlaying: true,
  displayVideoSrc: null,
};

export const useRuntimeStore = create<RuntimeStoreState>((set, get) => ({
  deviceInfo: null,
  connectionStatus: 'connecting',
  syncState: emptySync,
  playbackState: emptyPlayback,
  playbackRestricted: false,
  lastHeartbeatAt: null,
  heartbeatOk: false,
  startedAt: Date.now(),
  debugLogs: [],
  displayVideoSrc: null,
  displayPlaybackMeta: null,
  displayPaused: false,
  displayMuted: false,
  displayVolume: DEFAULT_VOLUME,
  displayRestartNonce: 0,
  displayVideoLoop: true,
  displayVideoEndedHandler: null,
  simulatorSessionActive: false,
  pendingRoute: null,
  bootLines: ['Perform6 runtime starting…'],
  setDeviceInfo: (deviceInfo) => set({ deviceInfo }),
  setSimulatorSession: ({ active, pendingRoute = null }) =>
    set({
      simulatorSessionActive: active,
      pendingRoute: active ? pendingRoute : null,
    }),
  setConnectionStatus: (connectionStatus) => set({ connectionStatus }),
  setSyncState: (partial) => set({ syncState: { ...get().syncState, ...partial } }),
  setPlaybackRestricted: (playbackRestricted) => {
    if (get().playbackRestricted === playbackRestricted) return;
    if (playbackRestricted) {
      get().setDisplayVideoSrc(null);
      get().setDisplayVideoEndedHandler(null);
      get().resetDisplayControls();
      get().setPlaybackManifest(null);
    }
    set({ playbackRestricted, ...(playbackRestricted ? {
      displayRestartNonce: get().displayRestartNonce + 1,
    } : {}) });
  },
  setPlaybackManifest: (manifest) =>
    set({
      playbackState: {
        ...get().playbackState,
        manifest,
        currentVideo: manifest?.screens[0]?.currentVideo ?? null,
        currentScreenId: manifest?.screens[0]?.id ?? null,
      },
    }),
  setDisplayVideoSrc: (displayVideoSrc, meta) => {
    const safeSrc = sanitizeDisplaySrc(displayVideoSrc);
    const safeFallback = sanitizeFallbackSrc(meta?.fallbackSrc);
    const prev = get();
    const nextMeta = safeSrc
      ? {
          screenKey: meta?.screenKey ?? 'SCREEN_1',
          mediaVersionId: meta?.mediaVersionId ?? null,
          title: meta?.title ?? null,
          fallbackSrc: safeFallback,
        }
      : null;
    const mediaChanged =
      safeSrc !== prev.displayVideoSrc ||
      nextMeta?.mediaVersionId !== prev.displayPlaybackMeta?.mediaVersionId;
    set({
      displayVideoSrc: safeSrc,
      displayPlaybackMeta: nextMeta,
      // Bump so LED bridge/SD bus always treats program switch as a new play.
      ...(mediaChanged
        ? { displayRestartNonce: prev.displayRestartNonce + 1 }
        : {}),
    });
  },
  resetDisplayControls: () => {
    set({
      displayPaused: false,
      displayMuted: false,
      displayVolume: DEFAULT_VOLUME,
      // Keep nonce — zeroing made Start Here look like a no-op vs idle (both "0").
      displayVideoLoop: true,
      displayVideoEndedHandler: null,
    });
  },
  toggleDisplayPaused: () => {
    const displayPaused = !get().displayPaused;
    set({ displayPaused });
    set({ playbackState: { ...get().playbackState, isPlaying: !displayPaused } });
  },
  toggleDisplayMuted: () => {
    const state = get();
    if (state.displayMuted) {
      const restored = state.displayVolume > 0 ? state.displayVolume : DEFAULT_VOLUME;
      set({
        displayMuted: false,
        displayVolume: restored,
      });
      return;
    }
    set({ displayMuted: true });
  },
  setDisplayMuted: (displayMuted) => set({ displayMuted }),
  setDisplayVolume: (displayVolume) => {
    const next = clampDisplayVolume(displayVolume);
    set({
      displayVolume: next,
      displayMuted: next === 0,
    });
  },
  setDisplayVideoLoop: (displayVideoLoop) => set({ displayVideoLoop }),
  setDisplayPaused: (displayPaused) => {
    set({ displayPaused });
    set({ playbackState: { ...get().playbackState, isPlaying: !displayPaused } });
  },
  setDisplayVideoEndedHandler: (displayVideoEndedHandler) => set({ displayVideoEndedHandler }),
  restartDisplayVideo: () =>
    set({ displayRestartNonce: get().displayRestartNonce + 1, displayPaused: false }),
  ensureDisplayRestartNonceAtLeast: (minimum) => {
    const safeMinimum = Number.isFinite(minimum) ? Math.max(0, Math.floor(minimum)) : 0;
    if (get().displayRestartNonce < safeMinimum) {
      set({ displayRestartNonce: safeMinimum });
    }
  },
  setPlaybackPlaying: (isPlaying) =>
    set({ playbackState: { ...get().playbackState, isPlaying } }),
  setHeartbeat: ({ at, ok }) => set({ lastHeartbeatAt: at, heartbeatOk: ok }),
  pushDebugLog: (entry) => {
    const log: DebugLogEntry = {
      ...entry,
      id: createId(),
      timestamp: new Date().toISOString(),
    };
    const bootLine = `${entry.category}: ${entry.message}`;
    set({
      debugLogs: [log, ...get().debugLogs].slice(0, 200),
      bootLines: [...get().bootLines, bootLine].slice(-40),
    });
  },
  pushBootLine: (line) => set({ bootLines: [...get().bootLines, line].slice(-40) }),
  clearDebugLogs: () => set({ debugLogs: [] }),
}));
