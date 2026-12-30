import type { HardwareProfile, PlaybackManifest } from '../shared/types';
import type { SyncCheckResponseData } from '../shared/types/api';
import { buildRuntimeManifest } from './manifest';
import { civilDateInTimeZone } from './scheduleClock';

const KEY = 'perform6-playback-manifest';

type OfflineManifestSource = Pick<
  SyncCheckResponseData,
  'device' | 'deployment' | 'config' | 'playbackManifest' | 'targetManifest' | 'schedule'
>;

interface CachedPlaybackState {
  savedAt: string;
  manifest: PlaybackManifest;
  source?: OfflineManifestSource;
  profile?: HardwareProfile;
  mediaVersionIds?: string[];
  verified?: true;
}

type OfflinePlayback =
  | { state: 'ready'; manifest: PlaybackManifest }
  | { state: 'unavailable' }
  | { state: 'empty' };

export function scheduledToday(
  source: Pick<SyncCheckResponseData, 'device' | 'schedule'>,
  now = new Date(),
) {
  const today = civilDateInTimeZone(now, source.device?.scheduleTimeZone);
  return source.schedule?.find(({ date }) => date === today);
}

function offlineSource(syncData: SyncCheckResponseData): OfflineManifestSource {
  return {
    device: syncData.device
      ? {
          id: syncData.device.id,
          rotationStartDate:
            syncData.device.effectiveRotationStartDate ??
            syncData.device.rotationStartDate,
          scheduleTimeZone: syncData.device.scheduleTimeZone ?? 'UTC',
          rotationCycleDays: syncData.device.rotationCycleDays ?? 36,
          // Do not persist the server's point-in-time rotation day. Offline
          // boot derives today's civil date in scheduleTimeZone.
        }
      : undefined,
    deployment: syncData.deployment,
    config: syncData.config,
    playbackManifest: syncData.playbackManifest,
    targetManifest: syncData.targetManifest,
    schedule: syncData.schedule,
  };
}

/** Persist last successful sync manifest so UI can play SD-cached clips offline after reboot. */
export function savePlaybackManifestCache(
  manifest: PlaybackManifest,
  syncData?: SyncCheckResponseData | null,
  profile?: HardwareProfile,
): void {
  try {
    localStorage.setItem(
      KEY,
      JSON.stringify({
        savedAt: new Date().toISOString(),
        manifest,
        source: syncData ? offlineSource(syncData) : undefined,
        profile,
        verified: true,
        mediaVersionIds: syncData?.media?.map(({ mediaVersionId }) => mediaVersionId),
      }),
    );
  } catch {
    /* quota / private mode */
  }
}

export function offlineMediaRetentionIds(): string[] {
  try {
    const raw = localStorage.getItem(KEY);
    const saved = raw ? JSON.parse(raw) as CachedPlaybackState : null;
    return saved?.verified && saved.source && scheduledToday(saved.source)
      ? saved.mediaVersionIds ?? []
      : [];
  } catch {
    return [];
  }
}

export function loadOfflinePlayback(profile?: HardwareProfile): OfflinePlayback {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return { state: 'empty' };
    const parsed = JSON.parse(raw) as Partial<CachedPlaybackState>;
    const savedAt = Date.parse(parsed.savedAt ?? '');
    if (!parsed.verified || !Number.isFinite(savedAt) || Date.now() < savedAt - 60_000) {
      return { state: 'unavailable' };
    }
    const sourceProfile = profile ?? parsed.profile;
    if (parsed.source && sourceProfile && scheduledToday(parsed.source)) {
      const rebuilt = buildRuntimeManifest(
        {
          syncJobId: parsed.manifest?.version ?? 'offline',
          ...parsed.source,
        },
        sourceProfile,
      );
      if (rebuilt) return { state: 'ready', manifest: rebuilt };
    }
    return { state: 'unavailable' };
  } catch {
    return { state: 'unavailable' };
  }
}

export function clearPlaybackManifestCache(): void {
  try {
    localStorage.removeItem(KEY);
  } catch {
    /* ignore */
  }
}
