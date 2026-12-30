import type { SyncMediaItem } from '../shared/types/api';
import {
  clearSdCached,
  hasSdCachedMedia,
  isPlayableMedia,
  isTransientMediaBusyError,
  resolveSdPlaybackUrl,
  type SdDownloadProgress,
} from './sdCacheBridge';
import {
  downloadMediaItemsViaAssetPool,
  isMediaAssetPoolAvailable,
} from './mediaAssetPool';
import { physicallyEvictMedia, loadPendingMediaEvictIds } from './mediaEvict';
import { realizeMediaAssetsViaRealizer } from './mediaRealize';
import { resolveMediaFileUrl } from './manifest';
import { offlineCacheService } from './offlineCache';
import { MEDIA_CAPACITY_RESERVE_BYTES } from './mediaStorePaths';
import { refreshSdStorageInfo } from './sdStorageInfo';
import { resetDownloadUiState, setDownloadUiState } from './downloadProgress';

export interface CachedMediaMeta {
  assetId: string;
  url: string;
  type: 'video';
  cachedAt: string;
  sizeBytes?: number;
  checksum?: string;
}

export interface DownloadProgress {
  bytesDownloaded: number;
  totalBytes: number | null;
}

/** Local playback URL from the extension-bearing realized media store. */
export async function resolveLocalPlaybackUrl(
  mediaVersionId: string,
  fallbackFileUrl?: string | null,
): Promise<string | null> {
  return resolveSdPlaybackUrl(mediaVersionId, fallbackFileUrl);
}

/** True when mediaVersionId is on SD (pool path or legacy .mp4). */
export async function hasLocalMediaBlob(
  mediaVersionId: string,
): Promise<boolean> {
  return hasSdCachedMedia(mediaVersionId);
}

export function revokeLocalPlaybackUrl(_mediaVersionId: string): void {
  // file:// URLs do not need revokeObjectURL
}

/**
 * Download one item via AssetPool, then realize it to an extension-bearing file.
 */
export async function downloadMediaItem(
  item: SyncMediaItem,
  onProgress?: (progress: DownloadProgress) => void | Promise<void>,
): Promise<number> {
  const { succeeded, failed } = await downloadMediaBatchToSd([item], async (p) => {
    await onProgress?.({
      bytesDownloaded: p.bytesDownloaded,
      totalBytes: p.totalBytes,
    });
  });
  if (failed.includes(item.mediaVersionId) || !succeeded.includes(item.mediaVersionId)) {
    throw new Error('SD media download failed');
  }
  const size = item.fileSize != null ? Number(item.fileSize) : 0;
  await offlineCacheService.storeMediaMeta({
    assetId: item.mediaVersionId,
    url: resolveMediaFileUrl(item.fileUrl),
    type: 'video',
    cachedAt: new Date().toISOString(),
    sizeBytes: size || undefined,
    checksum: item.checksum,
  });
  return size;
}

async function assertCapacityForDownload(
  items: SyncMediaItem[],
): Promise<string | null> {
  const needBytes = items.reduce((sum, item) => {
    if (hasSdCachedMedia(item.mediaVersionId)) return sum;
    const n = item.fileSize != null ? Number(item.fileSize) : 0;
    return sum + (Number.isFinite(n) && n > 0 ? n : 0);
  }, 0);
  if (needBytes <= 0) return null;

  const snap = await refreshSdStorageInfo(6_000);
  if (!snap || snap.freeBytes <= 0) return null;

  const required = needBytes + MEDIA_CAPACITY_RESERVE_BYTES;
  if (snap.freeBytes >= required) return null;

  return (
    `SD capacity: need ~${Math.ceil(required / 1048576)} MB ` +
    `(download ${Math.ceil(needBytes / 1048576)} MB + reserve) ` +
    `but only ${snap.freeMb} MB free`
  );
}

/**
 * BrightSign media path:
 * AssetPoolFetcher → AssetRealizer → perform6-media/<stable-name>.mp4.
 *
 * The XT2145 field player rejects extensionless AssetPool SHA256 objects in
 * native roVideoPlayer.PlayFile even though the HTML widget can read them.
 * AssetRealizer is the BrightSign-supported way to expose the downloaded pool
 * object under its manifest name; do not use Node copyFile (EPERM on the pool).
 */
export async function downloadMediaBatchToSd(
  items: SyncMediaItem[],
  onProgress?: (progress: SdDownloadProgress) => void | Promise<void>,
  options?: { manifest?: import('../shared/types').PlaybackManifest | null },
): Promise<{
  succeeded: string[];
  downloaded: string[];
  failed: string[];
  failureReasons: Record<string, string>;
  busy?: boolean;
}> {
  if (items.length === 0) {
    return { succeeded: [], downloaded: [], failed: [], failureReasons: {} };
  }

  const capacityError = await assertCapacityForDownload(items);
  if (capacityError) {
    console.warn('[Perform6] Media download blocked — capacity', capacityError);
    setDownloadUiState({
      phase: 'error',
      statusMessage: capacityError,
      totalFiles: items.length,
      completedFiles: 0,
    });
    // Do not stamp every row FAILED. The fetch never started; the next sync
    // shows those files as QUEUED again.
    return { succeeded: [], downloaded: [], failed: [], failureReasons: {} };
  }

  if (!isMediaAssetPoolAvailable()) {
    const reason =
      'Media asset pool unavailable — BrightSign AssetPool required (autorun prefetch disabled)';
    console.warn('[Perform6]', reason);
    setDownloadUiState({
      phase: 'error',
      statusMessage: reason,
      totalFiles: items.length,
      completedFiles: 0,
    });
    return { succeeded: [], downloaded: [], failed: [], failureReasons: {} };
  }

  const realizedIds = new Set<string>();
  const queuedIds = new Set<string>();
  const realizationErrors: Record<string, string> = {};
  const reports: Promise<void>[] = [];
  let realization = Promise.resolve();
  const enqueueRealization = (item: SyncMediaItem, retry = false) => {
    const { mediaVersionId, fileSize } = item;
    if (!retry && queuedIds.has(mediaVersionId)) return;
    queuedIds.add(mediaVersionId);
    // Only one AssetRealizer writes into the playback store at a time.
    realization = realization.then(async () => {
      if (realizedIds.has(mediaVersionId) && isPlayableMedia(mediaVersionId, fileSize)) return;
      realizedIds.delete(mediaVersionId);
      const bytes = fileSize != null ? Number(fileSize) : 0;
      const preparing = Promise.resolve().then(() => onProgress?.({
        mediaVersionId, bytesDownloaded: bytes, totalBytes: bytes || null, status: 'realizing',
      })).catch(() => {});
      reports.push(preparing);
      const result = await realizeMediaAssetsViaRealizer([item]);
      if (!result.succeeded.includes(mediaVersionId) || !isPlayableMedia(mediaVersionId, fileSize)) {
        realizationErrors[mediaVersionId] =
          result.failureReasons[mediaVersionId] ?? 'AssetRealizer did not produce playable media';
        return;
      }
      delete realizationErrors[mediaVersionId];
      realizedIds.add(mediaVersionId);
      reports.push(preparing.then(() => onProgress?.({
        mediaVersionId,
        bytesDownloaded: fileSize != null ? Number(fileSize) : 0,
        totalBytes: fileSize != null ? Number(fileSize) : null,
        status: 'done',
      })).catch((error: unknown) => {
        console.warn('[Perform6] Playable media progress callback failed', { mediaVersionId, error });
      }));
    }).catch((error: unknown) => {
      realizationErrors[mediaVersionId] = error instanceof Error ? error.message : String(error);
    });
  };

  const result = await downloadMediaItemsViaAssetPool(
    items,
    async (progress) => {
      if (progress.status === 'done') {
        await onProgress?.({ ...progress, status: 'realizing' });
        return;
      }
      if (
        progress.status === 'failed' &&
        isTransientMediaBusyError(progress.errorMessage)
      ) {
        return;
      }
      await onProgress?.(progress);
    },
    { ...options, onPoolReady: enqueueRealization },
  );

  if (result.busy) {
    return result;
  }

  // Collection completion also recovers files whose individual event was missed
  // or whose backing pool object was not ready when the event arrived.
  const poolReadyIds = new Set([
    ...result.succeeded,
    ...result.downloaded,
  ]);
  for (const item of items) {
    if (poolReadyIds.has(item.mediaVersionId)) enqueueRealization(item, true);
  }
  await realization;
  await Promise.all(reports);

  for (const id of realizedIds) delete result.failureReasons[id];

  result.succeeded = result.succeeded.filter((id) => realizedIds.has(id));
  result.downloaded = result.downloaded.filter((id) => realizedIds.has(id));
  for (const id of [...poolReadyIds]) {
    if (realizedIds.has(id)) continue;
    if (!result.failed.includes(id)) result.failed.push(id);
    result.failureReasons[id] =
      realizationErrors[id] ??
      result.failureReasons[id] ??
      'AssetRealizer did not produce playable media';
  }
  result.failed = result.failed.filter((id) => !realizedIds.has(id));

  const missing = items.filter(
    (item) => !realizedIds.has(item.mediaVersionId),
  );

  if (missing.length > 0) {
    console.warn('[Perform6] Media pipeline incomplete — pool or realization failed', {
      missing: missing.length,
      reasons: missing.map((m) => ({
        id: m.mediaVersionId,
        reason: result.failureReasons[m.mediaVersionId] ?? 'missing',
      })),
    });
    setDownloadUiState({
      phase: 'error',
      statusMessage:
        missing.length === items.length
          ? 'Media download failed (AssetPool)'
          : `Some media failed (${missing.length}) — AssetPool only`,
      totalFiles: items.length,
      completedFiles: realizedIds.size,
    });
  } else {
    resetDownloadUiState();
  }

  for (const item of items) {
    if (!realizedIds.has(item.mediaVersionId)) continue;
    await offlineCacheService.storeMediaMeta({
      assetId: item.mediaVersionId,
      url: resolveMediaFileUrl(item.fileUrl),
      type: 'video',
      cachedAt: new Date().toISOString(),
      sizeBytes: item.fileSize != null ? Number(item.fileSize) : undefined,
      checksum: item.checksum,
    });
  }
  return result;
}

export async function evictCachedMedia(
  mediaVersionIds: string[],
  options?: {
    retainItems?: SyncMediaItem[];
    retainIds?: string[];
    /** When true, only clear marks (no disk/pool). Default false. */
    marksOnly?: boolean;
  },
): Promise<void> {
  if (mediaVersionIds.length === 0) return;

  if (!options?.marksOnly) {
    try {
      const result = await physicallyEvictMedia({
        evictIds: mediaVersionIds,
        retainItems: options?.retainItems ?? [],
        retainIds: options?.retainIds,
      });
      // Only drop offline-cache meta for IDs that actually left disk.
      // Pending failures remain for the next sync retry.
      const pending = new Set(loadPendingMediaEvictIds());
      const removed = mediaVersionIds.filter((id) => !pending.has(id));
      if (removed.length > 0) {
        await offlineCacheService.removeMany(removed);
      }
      console.info('[Perform6] Evict cached media finished', result);
      return;
    } catch (e) {
      console.warn(
        '[Perform6] Physical evict failed — leaving marks for retry (no silent wipe)',
        e instanceof Error ? e.message : e,
      );
      return;
    }
  }

  clearSdCached(mediaVersionIds);
  await offlineCacheService.removeMany(mediaVersionIds);
}

/** @deprecated Use downloadMediaItem — kept for tests */
export async function simulateDownload(item: SyncMediaItem): Promise<CachedMediaMeta> {
  const bytes = await downloadMediaItem(item);
  return {
    assetId: item.mediaVersionId,
    url: resolveMediaFileUrl(item.fileUrl),
    type: 'video',
    cachedAt: new Date().toISOString(),
    sizeBytes: bytes,
    checksum: item.checksum,
  };
}
