import type { DeviceAuthContext, SyncCheckResponseData } from '../shared/types/api';
import type { HardwareProfile, PlaybackManifest } from '../shared/types';
import {
  addCachedMediaVersionId,
  buildRuntimeManifest,
  getCachedMediaVersionIds,
  removeCachedMediaVersionIds,
} from './manifest';
import { downloadMediaBatchToSd, evictCachedMedia } from './media';
import {
  clearPendingMediaEvictIds,
  loadPendingMediaEvictIds,
  sweepOrphanRealizedMedia,
} from './mediaEvict';
import { checkOtaUpdate } from './ota';
import { applyOtaUpdate } from './otaApply';
import { flushDeviceLogs } from './deviceLogsApi';
import {
  clearSdCached,
  getSdCachedUrl,
  isPlayableMedia,
  isTransientMediaBusyError,
  listSdCachedMediaVersionIds,
  reconcileSdCacheMarksFromDisk,
  reconcileEncryptedSdRepresentations,
  realizedMediaFileSize,
} from './sdCacheBridge';
import { touchProgramMediaVersionIds } from './touchProgramGate';
import {
  checkSync,
  reportDownloadCompleteWithRetry,
  reportDownloadProgress,
  reportSyncStatus,
} from './sync';
import { isMediaSyncPaused } from './perform6Ops';
import {
  clearEncryptedMediaCached,
  encryptedCachedMediaVersionIds,
  markEncryptedMediaCached,
  stageEncryptedMediaKeys,
} from './mediaEncryption';
import { ApiError } from './api';
import { offlineMediaRetentionIds } from './playbackManifestCache';

export interface SyncEngineResult {
  success: boolean;
  verifiedMediaSync?: boolean;
  manifest: PlaybackManifest | null;
  syncData: SyncCheckResponseData | null;
  ota?: Awaited<ReturnType<typeof checkOtaUpdate>>;
  otaApplied?: boolean;
  otaError?: string;
  error?: string;
  /** Transport-level API failure (status 0), safe for cached offline fallback. */
  offlineUnavailable?: boolean;
  completeReportFailures?: number;
}

export interface SyncEngineHooks {
  /** Apply playlist as soon as sync-check returns — do not wait for the full SD fill. */
  onManifest?: (manifest: PlaybackManifest | null, syncData: SyncCheckResponseData) => void;
}

export interface SyncEngineOptions {
  /** Bypass pauseMediaSync for a one-shot sync (syncOnBoot). */
  forceMediaSync?: boolean;
  /** Skip OTA apply (default on periodic sync — OTA is admin-only). */
  skipOta?: boolean;
  /** Admin Install OTA only — required to apply; never auto on sync. */
  forceOta?: boolean;
  /** Skip media downloads (OTA-only pass while media pipeline is busy). */
  skipMedia?: boolean;
}

function p0MediaVersionIds(
  manifest: PlaybackManifest | null,
  profile: HardwareProfile,
): Set<string> {
  const ids = new Set<string>();
  if (!manifest) return ids;

  if (profile === 'XT2145') {
    const idle = manifest.screens.find((screen) => screen.id === 'touch-default');
    if (idle?.currentVideo?.id) ids.add(idle.currentVideo.id);
    return ids;
  }

  if (profile === 'XC4055') {
    for (const screen of manifest.screens) {
      const target = screen.displayTarget;
      if (
        (target === 'SCREEN_1' || target === 'SCREEN_2' || target === 'SCREEN_3') &&
        screen.currentVideo?.id
      ) {
        ids.add(screen.currentVideo.id);
      }
    }
    return ids;
  }

  for (const screen of manifest.screens) {
    if (screen.currentVideo?.id) ids.add(screen.currentVideo.id);
  }
  return ids;
}

export async function runSyncEngine(
  auth: DeviceAuthContext,
  profile: HardwareProfile,
  hooks?: SyncEngineHooks,
  options?: SyncEngineOptions,
): Promise<SyncEngineResult> {
  const startMs = Date.now();
  let completeReportFailures = 0;
  const mediaSyncAllowed =
    options?.skipMedia !== true &&
    (!isMediaSyncPaused() || options?.forceMediaSync === true);

  try {
    try {
      await reconcileSdCacheMarksFromDisk();
    } catch {
      /* best-effort — localStorage still used if FS list fails */
    }

    const claimedIds = [
      ...new Set([...getCachedMediaVersionIds(), ...listSdCachedMediaVersionIds()]),
    ];
    // Only advertise an extension-bearing realized file as playback-ready.
    // Pool-only marks must be returned by sync-check once more so AssetRealizer
    // can expose them without re-downloading their hash objects.
    const verifiedCachedIds = claimedIds.filter((id) => isPlayableMedia(id));
    for (const id of claimedIds) {
      if (verifiedCachedIds.includes(id)) continue;
      removeCachedMediaVersionIds([id]);
      if (getSdCachedUrl(id) && !isPlayableMedia(id)) {
        clearSdCached([id]);
      }
    }

    const syncData = await checkSync(auth, {
      cachedMediaVersionIds: verifiedCachedIds,
      encryptedCachedMediaVersionIds:
        encryptedCachedMediaVersionIds(verifiedCachedIds),
    });

    // Key staging is isolated from storage and playback. The server supplies
    // encryption metadata only for an explicitly allow-listed device+asset.
    stageEncryptedMediaKeys(syncData.media ?? []);

    // A prior runtime may have persisted the plaintext URL for this same
    // media-version ID. Adopt the encrypted representation only after its
    // exact manifest-derived filename and byte length are present on SD.
    let repairedEncryptedIds: string[] = [];
    try {
      repairedEncryptedIds = await reconcileEncryptedSdRepresentations(
        syncData.media ?? [],
      );
    } catch (error) {
      console.warn(
        '[Perform6] Encrypted SD representation repair failed safely',
        error instanceof Error ? error.message : String(error),
      );
    }
    for (const id of repairedEncryptedIds) markEncryptedMediaCached(id);

    const retainIds = [...new Set([
      ...(syncData.retainMediaVersionIds ?? []),
      ...offlineMediaRetentionIds(),
    ])];
    if (mediaSyncAllowed && (syncData.evictMediaVersionIds?.length || loadPendingMediaEvictIds().length)) {
      const retainIdSet = new Set<string>(
        [
          ...retainIds,
          ...(syncData.media ?? []).map((m) => m.mediaVersionId),
          ...(syncData.requiredMedia ?? []).map((m) => m.mediaVersionId),
        ].filter(Boolean),
      );
      // Drop pending IDs that the server now retains (no re-delete).
      const pendingDrop = loadPendingMediaEvictIds().filter((id) =>
        retainIdSet.has(id),
      );
      if (pendingDrop.length > 0) {
        clearPendingMediaEvictIds(pendingDrop);
      }
      const evictIds = [
        ...new Set([
          ...(syncData.evictMediaVersionIds ?? []),
          ...loadPendingMediaEvictIds(),
        ]),
      ].filter((id) => !retainIdSet.has(id));
      if (evictIds.length > 0) {
        clearEncryptedMediaCached(evictIds);
        await evictCachedMedia(evictIds, {
          retainItems: [
            ...(syncData.media ?? []),
            ...(syncData.requiredMedia ?? []),
          ],
          retainIds,
        });
        removeCachedMediaVersionIds(
          evictIds.filter((id) => !loadPendingMediaEvictIds().includes(id)),
        );
      }
      // Keep store aligned with retain set even if server omitted some orphans.
      try {
        await sweepOrphanRealizedMedia({
          retainItems: [
            ...(syncData.media ?? []),
            ...(syncData.requiredMedia ?? []),
          ],
          retainIds,
        });
      } catch (error) {
        console.warn(
          '[Perform6] Orphan media sweep after evict failed safely',
          error instanceof Error ? error.message : String(error),
        );
      }
    } else if (mediaSyncAllowed && syncData.retainMediaVersionIds?.length) {
      // Lead-window catch-up: retain known but no new evict IDs — still sweep orphans.
      try {
        await sweepOrphanRealizedMedia({
          retainItems: [
            ...(syncData.media ?? []),
            ...(syncData.requiredMedia ?? []),
          ],
          retainIds,
        });
      } catch {
        /* best-effort */
      }
    }

    const manifest = buildRuntimeManifest(syncData, profile);
    if (mediaSyncAllowed) hooks?.onManifest?.(manifest, syncData);

    const ota = await checkOtaUpdate(syncData.runtime ?? null);
    let otaApplied = false;
    let otaError: string | undefined;

    const adminOta = options?.forceOta === true;
    // Periodic sync never applies OTA. Admin Install must pass forceOta.
    const skipOta = !adminOta || options?.skipOta === true;

    const updateAvailable =
      syncData.runtime?.updateAvailable === true || ota.updateAvailable === true;

    if (!adminOta) {
      if (updateAvailable) {
        console.info(
          '[Perform6] OTA update available — waiting for admin Install (auto-OTA disabled)',
          { version: ota.version ?? syncData.runtime?.version },
        );
      }
    } else if (skipOta) {
      console.info(
        '[Perform6] OTA skipped — skipOta requested (media pipeline independent)',
      );
    } else {
      // Always run apply on Admin Install — even when sync says updateAvailable=false.
      // Previously that gate caused a silent no-op (click → heartbeat → nothing).
      console.info('[Perform6] OTA admin Install — applying', {
        syncUpdateAvailable: updateAvailable,
        syncTarget: syncData.runtime?.version ?? null,
      });
      try {
        await flushDeviceLogs(auth);
      } catch {
        /* best-effort */
      }
      const applied = await applyOtaUpdate(auth, {
        allowWhenPaused: true,
        clearFailCooldown: true,
      });
      if (applied.applied) {
        return {
          success: true,
          manifest,
          syncData,
          ota: { ...ota, version: applied.version ?? ota.version },
          otaApplied: true,
          completeReportFailures,
        };
      }
      if (applied.error) {
        otaError = applied.error;
        console.warn(
          '[Perform6] OTA failed — media continues on separate path',
          applied.error,
        );
      } else {
        otaError =
          applied.version != null
            ? `No OTA action — device already at/above live v${applied.version} (publish a newer release)`
            : 'No OTA action — no active published release (or package missing on server)';
        console.warn('[Perform6] OTA admin Install no-op', otaError);
      }
    }

    if (otaError) {
      console.info('[Perform6] Proceeding with media download after OTA failure');
    }

    if (!mediaSyncAllowed) {
      console.info(
        options?.skipMedia
          ? '[Perform6] Media download skipped — media pipeline busy or skipMedia'
          : '[Perform6] Media download skipped — pauseMediaSync in perform6-ops.json',
      );
      try {
        await flushDeviceLogs(auth);
      } catch {
        /* best-effort */
      }
      return {
        success: true,
        manifest,
        syncData,
        ota,
        otaApplied,
        otaError,
        completeReportFailures,
      };
    }

    const onAirIds = p0MediaVersionIds(manifest, profile);
    const programIds =
      profile === 'XT2145' ? touchProgramMediaVersionIds(manifest) : new Set<string>();

    const mediaItems = [...(syncData.media ?? [])].sort((a, b) => {
      const rank = (id: string, role?: string) => {
        if (onAirIds.has(id)) return 0;
        if (programIds.has(id)) return 1;
        if (role === 'current' || !role) return 2;
        if (role === 'prefetch') return 3;
        return 4;
      };
      return rank(a.mediaVersionId, a.weekRole) - rank(b.mediaVersionId, b.weekRole);
    });

    const downloadStart = Date.now();
    let failed: string[] = [];

    const progressLastSentMs = new Map<string, number>();
    const PROGRESS_REPORT_INTERVAL_MS = 3_000;
    const reportedSuccess = new Set<string>();
    const reportedFailed = new Set<string>();

    if (mediaItems.length > 0) {
      // AssetPoolFetcher → AssetRealizer → extension-bearing local playback file.
      // Byte posts mirror the touch card. They do not change AssetPool / realize / OTA.
      const batch = await downloadMediaBatchToSd(
        mediaItems,
        async (progress) => {
          if (progress.status === 'done' || progress.status === 'skip') {
            if (!isPlayableMedia(progress.mediaVersionId, progress.totalBytes)) {
              try {
                await reportDownloadProgress(auth, {
                  syncJobId: syncData.syncJobId,
                  mediaVersionId: progress.mediaVersionId,
                  bytesDownloaded: String(Math.max(0, progress.bytesDownloaded)),
                  totalBytes:
                    progress.totalBytes != null
                      ? String(progress.totalBytes)
                      : undefined,
                  phase: 'REALIZING',
                  doneCount: progress.doneCount,
                  totalCount: progress.totalCount,
                });
              } catch {
                /* best-effort */
              }
              return;
            }
            try {
              await reportDownloadCompleteWithRetry(auth, {
                syncJobId: syncData.syncJobId,
                mediaVersionId: progress.mediaVersionId,
                status: 'SUCCESS',
                bytesDownloaded: String(realizedMediaFileSize(progress.mediaVersionId)),
                durationMs: Date.now() - downloadStart,
              });
              reportedSuccess.add(progress.mediaVersionId);
            } catch {
              /* batch-end loop retries this one file */
            }
            return;
          }
          if (progress.status === 'failed') {
            if (isTransientMediaBusyError(progress.errorMessage)) {
              return;
            }
            try {
              await reportDownloadCompleteWithRetry(auth, {
                syncJobId: syncData.syncJobId,
                mediaVersionId: progress.mediaVersionId,
                status: 'FAILED',
                durationMs: Date.now() - downloadStart,
                errorMessage:
                  progress.errorMessage ??
                  'Media download failed (asset pool / SD cache)',
              });
              reportedFailed.add(progress.mediaVersionId);
            } catch {
              /* batch-end loop retries this one file */
            }
            return;
          }
          const bytes = progress.bytesDownloaded;
          if (progress.status === 'progress' && !(bytes > 0)) return;
          if (progress.status === 'progress') {
            const lastMs = progressLastSentMs.get(progress.mediaVersionId) ?? 0;
            if (Date.now() - lastMs < PROGRESS_REPORT_INTERVAL_MS) return;
          }
          if (
            progress.status !== 'progress' &&
            progress.status !== 'start' &&
            progress.status !== 'realizing'
          ) {
            return;
          }
          progressLastSentMs.set(progress.mediaVersionId, Date.now());
          try {
            await reportDownloadProgress(auth, {
              syncJobId: syncData.syncJobId,
              mediaVersionId: progress.mediaVersionId,
              bytesDownloaded: String(Math.max(0, bytes)),
              totalBytes:
                progress.totalBytes != null
                  ? String(progress.totalBytes)
                  : undefined,
              phase:
                progress.status === 'start'
                  ? 'START'
                  : progress.status === 'realizing'
                    ? 'REALIZING'
                    : 'DOWNLOADING',
              doneCount: progress.doneCount,
              totalCount: progress.totalCount,
            });
          } catch {
            /* best-effort — never block pool download */
          }
        },
        { manifest },
      );
      failed = batch.failed;
      const failureReasons = batch.failureReasons;

      if (batch.busy) {
        console.info('[Perform6] Media batch deferred — another fetcher is active');
      }

      for (const item of mediaItems) {
        if (isPlayableMedia(item.mediaVersionId, item.fileSize)) {
          addCachedMediaVersionId(item.mediaVersionId);
          if (item.encryption) markEncryptedMediaCached(item.mediaVersionId);
          if (reportedSuccess.has(item.mediaVersionId)) continue;
          try {
            await reportDownloadCompleteWithRetry(auth, {
              syncJobId: syncData.syncJobId,
              mediaVersionId: item.mediaVersionId,
              status: 'SUCCESS',
              bytesDownloaded: String(realizedMediaFileSize(item.mediaVersionId)),
              durationMs: Date.now() - downloadStart,
            });
          } catch {
            completeReportFailures += 1;
          }
        } else if (
          failed.includes(item.mediaVersionId) &&
          !reportedFailed.has(item.mediaVersionId) &&
          !isTransientMediaBusyError(failureReasons[item.mediaVersionId])
        ) {
          try {
            await reportDownloadCompleteWithRetry(auth, {
              syncJobId: syncData.syncJobId,
              mediaVersionId: item.mediaVersionId,
              status: 'FAILED',
              durationMs: Date.now() - downloadStart,
              errorMessage:
                failureReasons[item.mediaVersionId] ??
                'Media download failed (asset pool / SD cache)',
            });
          } catch {
            completeReportFailures += 1;
          }
        }
      }
    }

    const expectedDownloads = mediaItems.length;
    const cachedCount = mediaItems.filter((item) =>
      isPlayableMedia(item.mediaVersionId, item.fileSize),
    ).length;
    const hasIncompleteDownloads =
      expectedDownloads > 0 && cachedCount < expectedDownloads;
    const hasUnreportedCompletions = completeReportFailures > 0;
    const jobOk = !hasIncompleteDownloads && !hasUnreportedCompletions;

    const reportedStatus = await reportSyncStatus(auth, {
      syncJobId: syncData.syncJobId,
      status: jobOk ? 'SUCCESS' : 'FAILED',
      message:
        expectedDownloads > 0
          ? `Cached ${cachedCount}/${expectedDownloads} media files` +
            (hasUnreportedCompletions
              ? `; ${completeReportFailures} completion report(s) failed`
              : '')
          : undefined,
    });
    const success = jobOk && reportedStatus.status === 'SUCCESS';

    try {
      await flushDeviceLogs(auth);
    } catch {
      /* best-effort */
    }

    return {
      success,
      verifiedMediaSync: success && expectedDownloads > 0,
      manifest,
      syncData,
      ota,
      otaApplied,
      otaError,
      error: success
        ? undefined
        : `Cached ${cachedCount}/${expectedDownloads} playable media files`,
      completeReportFailures,
    };
  } catch (e) {
    return {
      success: false,
      manifest: null,
      syncData: null,
      error: e instanceof Error ? e.message : 'Sync failed',
      offlineUnavailable: e instanceof ApiError && e.status === 0,
      completeReportFailures,
    };
  } finally {
    void startMs;
  }
}
