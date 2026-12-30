/**
 * BrightSign asset-pool media delivery (separate from OTA).
 * Staging + playable pool: /storage/sd/perform6-media-pool (OS 9.1); docs fallback sd/….
 * Pool objects are subsequently exposed as extension-bearing playback files by
 * BrightSign AssetRealizer. Node copyFile must never be used for pool objects.
 * Autorun led-cache-prefetch is disabled (bridge-inbound unreliable).
 */
import type { SyncMediaItem } from '../shared/types/api';
import { resolveMediaFileUrl } from './manifest';
import { cacheNameFor } from './sdCacheName';
import {
  MEDIA_ASSET_POOL_DIR,
  MEDIA_ASSET_POOL_DIR_DOCS,
} from './brightSignPoolPath';
import {
  clearSdCached,
  getMediaPoolPath,
  hasSdCachedMedia,
  isTransientMediaBusyError,
  markMediaPoolPath,
  markSdDownloadConfirmed,
  clearMediaPoolPathMarks,
  emitSdCacheProgress,
  type SdDownloadProgress,
} from './sdCacheBridge';
import {
  estimateEtaSeconds,
  resetDownloadUiState,
  setDownloadUiState,
} from './downloadProgress';
import { labelForMediaVersionId } from './touchProgramGate';
import { probeBrightSignAssetPool } from './assetPoolProbe';
import { getNodeFs, toNodeSdPath } from '../platform/brightSignNode';
import { ensureAssetPoolDirectory } from './assetPoolBootstrap';

/** AssetPool constructor path (/storage/sd/perform6-media-pool on OS 9.1). */
export const MEDIA_POOL_PATH = MEDIA_ASSET_POOL_DIR;
/** BrightSign protectAssets name for media (never use perform6-ota). */
export const MEDIA_POOL_PROTECT_NAME = 'perform6-media';

/** ProtectAssets should be a short metadata operation, not a media transfer. */
const POOL_PROTECT_MS = 60_000;
/**
 * AssetPoolFetcher can be silent for several minutes while a large file is in
 * flight. Keep this safely above BrightSign's documented 300-second default
 * progress interval; the collection promise remains the source of truth.
 */
const POOL_START_MS = 10 * 60_000;
/**
 * Mid-download: no byte progress / fileevent for this long → abort.
 * Timer resets on real progress. Longer than before so slow gym links can finish.
 */
const POOL_STALL_MS = 15 * 60_000;
/** Absolute max for downloadInProgress flag — must cover multi-GB VOD. */
const POOL_LOCK_MAX_MS = 8 * 60 * 60_000;

type BrightSignRequire = (id: string) => unknown;

type AssetHash = { method: string; hex: string };

export type MediaAsset = {
  name: string;
  link: string;
  size?: number;
  hash?: AssetHash;
  changeHint?: string;
  changehint?: string;
};

type AssetPoolInstance = {
  protectAssets: (name: string, list: MediaAsset[]) => Promise<void> | void;
};

type ProgressEventDetail = {
  type?: string;
  filename?: string;
  index?: number;
  total?: number;
  currentFileTransferred?: number;
  currentFileTotal?: number;
};

type ProgressEvent = ProgressEventDetail & { detail?: ProgressEventDetail };

type FileEventDetail = {
  type?: string;
  filename?: string;
  index?: number;
  responseCode?: number;
  error?: string;
  failureReason?: string;
};

type FileEvent = FileEventDetail & { detail?: FileEventDetail };

type AssetPoolFetcherInstance = {
  start: (list: MediaAsset[], params?: Record<string, unknown>) => Promise<void>;
  cancel: () => Promise<void>;
  addEventListener: (
    type: string,
    handler: (event: ProgressEvent | FileEvent) => void,
  ) => void;
  removeEventListener?: (
    type: string,
    handler: (event: ProgressEvent | FileEvent) => void,
  ) => void;
  /** Available on BrightSign implementations that expose ifAssetFetcher. */
  getFailureReason?: () => string | Promise<string>;
};

type AssetPoolFilesInstance = {
  getPath: (name: string) => Promise<string> | string;
};

type AssetPoolCtor = new (path: string) => AssetPoolInstance;
type AssetPoolFetcherCtor = new (pool: AssetPoolInstance) => AssetPoolFetcherInstance;
type AssetPoolFilesCtor = new (
  pool: AssetPoolInstance,
  list: MediaAsset[],
) => AssetPoolFilesInstance;

let pool: AssetPoolInstance | null = null;
let fetcher: AssetPoolFetcherInstance | null = null;
let FetcherClassRef: AssetPoolFetcherCtor | null = null;
let activeFetch: AssetPoolFetcherInstance | null = null;
let modulesLoaded = false;
let modulesAvailable = false;
let AssetPoolFilesClass: AssetPoolFilesCtor | null = null;
let downloadInProgress = false;
let downloadStartedAtMs = 0;
/** Active listener pair — removed before each new fetch to avoid MaxListeners leaks. */
let boundFileListener: ((event: FileEvent) => void) | null = null;
let boundProgressListener: ((event: ProgressEvent) => void) | null = null;

function detachFetcherListeners(target: AssetPoolFetcherInstance | null): void {
  if (!target) return;
  if (boundFileListener && typeof target.removeEventListener === 'function') {
    try {
      target.removeEventListener('fileevent', boundFileListener);
    } catch {
      /* ignore */
    }
  }
  if (boundProgressListener && typeof target.removeEventListener === 'function') {
    try {
      target.removeEventListener('progressevent', boundProgressListener);
    } catch {
      /* ignore */
    }
  }
  boundFileListener = null;
  boundProgressListener = null;
}

/** BrightSign JavaScript events expose their payload under `detail`. */
function eventDetail<T extends object>(event: T & { detail?: T }): T {
  return event.detail && typeof event.detail === 'object' ? event.detail : event;
}

/**
 * Map AssetPool file/progress events onto a SyncMediaItem.
 * BrightSign often omits usable filenames on collection ticks — fall back to
 * `index` into the active needFetch list (0- or 1-based). Reporting only.
 */
function resolvePoolEventItem(
  detail: { filename?: string; index?: number },
  byName: Map<string, SyncMediaItem>,
  needFetch: MediaAsset[],
): SyncMediaItem | null {
  const rawName = String(detail.filename ?? '').trim();
  if (rawName) {
    const direct = byName.get(rawName);
    if (direct) return direct;
    const base = rawName.split(/[/\\]/).pop() ?? rawName;
    if (base) {
      const byBase = byName.get(base);
      if (byBase) return byBase;
    }
    for (const [name, item] of byName) {
      if (
        rawName === name ||
        rawName.endsWith(`/${name}`) ||
        rawName.endsWith(`\\${name}`) ||
        (base.length > 0 && (name === base || name.endsWith(base)))
      ) {
        return item;
      }
    }
  }

  if (detail.index == null) return null;
  const idx = Number(detail.index);
  if (!Number.isFinite(idx)) return null;
  for (const candidate of [idx, idx - 1]) {
    if (candidate < 0 || candidate >= needFetch.length) continue;
    const asset = needFetch[candidate];
    if (!asset) continue;
    const item = byName.get(asset.name);
    if (item) return item;
  }
  return null;
}

/** Fresh fetcher per download when removeEventListener is missing (OS EventEmitter leak). */
function recreateFetcher(): AssetPoolFetcherInstance | null {
  if (!pool || !FetcherClassRef) return fetcher;
  detachFetcherListeners(fetcher);
  try {
    fetcher = new FetcherClassRef(pool);
    return fetcher;
  } catch (e) {
    console.warn(
      '[Perform6] Media asset pool fetcher recreate failed',
      e instanceof Error ? e.message : e,
    );
    return fetcher;
  }
}

async function fetcherFailureReason(
  target: AssetPoolFetcherInstance,
): Promise<string | null> {
  if (typeof target.getFailureReason !== 'function') return null;
  try {
    const value = await Promise.resolve(target.getFailureReason());
    const reason = String(value ?? '').trim();
    return reason || null;
  } catch (error) {
    return `getFailureReason failed: ${error instanceof Error ? error.message : String(error)}`;
  }
}

function downloadOrigins(assets: MediaAsset[]): string[] {
  const origins = new Set<string>();
  for (const asset of assets) {
    try {
      origins.add(new URL(asset.link).origin);
    } catch {
      origins.add('(invalid-or-relative-url)');
    }
  }
  return [...origins];
}

function getRequire(): BrightSignRequire | null {
  const g = globalThis as { require?: BrightSignRequire };
  if (typeof g.require === 'function') return g.require;
  if (
    typeof window !== 'undefined' &&
    typeof (window as unknown as { require?: BrightSignRequire }).require === 'function'
  ) {
    return (window as unknown as { require: BrightSignRequire }).require;
  }
  return null;
}

function loadModules(): boolean {
  if (modulesAvailable && pool && fetcher) return true;
  if (modulesLoaded && !modulesAvailable) return false;

  const probe = probeBrightSignAssetPool();
  if (!probe.assetpool || !probe.assetpoolfetcher) {
    modulesLoaded = true;
    modulesAvailable = false;
    console.info('[Perform6] Media asset pool unavailable', probe);
    return false;
  }

  const req = getRequire();
  if (!req) {
    modulesLoaded = true;
    modulesAvailable = false;
    return false;
  }

  // XT2145 / OS 9.1: /storage/sd/… works. Docs `sd/…` fallback only.
  // Never probe SD: or sd:/ — those become "/SD:" / "/sd:/…" and spam the log.
  const pathCandidates = [MEDIA_POOL_PATH, MEDIA_ASSET_POOL_DIR_DOCS];

  try {
    const PoolClass = req('@brightsign/assetpool') as AssetPoolCtor;
    const FetcherClass = req('@brightsign/assetpoolfetcher') as AssetPoolFetcherCtor;
    FetcherClassRef = FetcherClass;

    const directory = ensureAssetPoolDirectory(getNodeFs(), MEDIA_POOL_PATH);
    if (directory.created) {
      console.info('[Perform6] Media asset pool directory created', {
        path: MEDIA_POOL_PATH,
      });
    } else if (!directory.ready) {
      console.warn('[Perform6] Media asset pool directory unavailable', {
        path: MEDIA_POOL_PATH,
        reason: directory.reason,
      });
    }

    let lastErr: unknown = null;
    for (const path of pathCandidates) {
      try {
        pool = new PoolClass(path);
        fetcher = new FetcherClass(pool);
        console.info('[Perform6] Media asset pool ready', { path });
        lastErr = null;
        break;
      } catch (e) {
        lastErr = e;
        pool = null;
        fetcher = null;
        console.warn(
          '[Perform6] Media asset pool path failed',
          path,
          e instanceof Error ? e.message : e,
        );
      }
    }

    if (!pool || !fetcher) {
      // Folder may not exist yet — allow retry after autorun CreateDirectory.
      const msg = lastErr instanceof Error ? lastErr.message : String(lastErr ?? '');
      if (/not accessible|not found|no such/i.test(msg)) {
        modulesLoaded = false;
        modulesAvailable = false;
        console.warn(
          '[Perform6] Media asset pool init deferred (dir missing?) — will retry',
          msg,
        );
        return false;
      }
      throw lastErr instanceof Error
        ? lastErr
        : new Error('Media asset pool unavailable (all paths failed)');
    }

    try {
      AssetPoolFilesClass = req('@brightsign/assetpoolfiles') as AssetPoolFilesCtor;
    } catch {
      try {
        AssetPoolFilesClass = req('@brightsign/assetfiles') as AssetPoolFilesCtor;
      } catch {
        AssetPoolFilesClass = null;
      }
    }

    modulesLoaded = true;
    modulesAvailable = true;
  } catch (e) {
    modulesLoaded = true;
    modulesAvailable = false;
    pool = null;
    fetcher = null;
    console.warn(
      '[Perform6] Media asset pool init failed',
      e instanceof Error ? e.message : e,
    );
  }

  return modulesAvailable;
}

export function isMediaAssetPoolAvailable(): boolean {
  return loadModules();
}

export function isMediaAssetPoolDownloadInProgress(): boolean {
  if (!downloadInProgress) return false;
  if (
    downloadStartedAtMs > 0 &&
    Date.now() - downloadStartedAtMs > POOL_LOCK_MAX_MS
  ) {
    console.warn(
      '[Perform6] Media asset pool lock expired — clearing stuck flag',
      { ageMs: Date.now() - downloadStartedAtMs },
    );
    downloadInProgress = false;
    downloadStartedAtMs = 0;
    return false;
  }
  return true;
}

export function forceClearMediaAssetPoolLock(reason: string): void {
  if (!downloadInProgress) return;
  console.warn('[Perform6] Media asset pool lock force-cleared', reason);
  downloadInProgress = false;
  downloadStartedAtMs = 0;
}

export function getMediaPoolPlaybackPath(mediaVersionId: string): string | null {
  return getMediaPoolPath(mediaVersionId);
}

export function clearMediaPoolPlaybackPaths(mediaVersionIds?: string[]): void {
  clearMediaPoolPathMarks(mediaVersionIds);
}

function toFileUrl(sdPath: string): string {
  if (sdPath.startsWith('file://')) return sdPath;
  if (sdPath.startsWith('/storage/sd/')) {
    return `file:///SD:/${sdPath.slice('/storage/sd/'.length)}`;
  }
  if (sdPath.startsWith('SD:/') || sdPath.startsWith('sd:/')) {
    return `file:///${sdPath.replace(/^sd:/i, 'SD:')}`;
  }
  if (sdPath.startsWith('sd/')) {
    return `file:///SD:/${sdPath.slice(3)}`;
  }
  if (sdPath.length > 0 && !sdPath.includes('://')) {
    return `file:///SD:/${sdPath.replace(/^\/+/, '')}`;
  }
  return sdPath;
}

function parseAssetHash(checksum?: string): AssetHash | undefined {
  if (!checksum) return undefined;
  const hex = checksum.trim().toLowerCase().replace(/^sha-?(1|256|512):/i, '');
  if (/^[a-f0-9]{64}$/.test(hex)) return { method: 'sha256', hex };
  if (/^[a-f0-9]{40}$/.test(hex)) return { method: 'sha1', hex };
  if (/^[a-f0-9]{128}$/.test(hex)) return { method: 'sha512', hex };
  return undefined;
}

/** Reporting cadence shared with the portal poll. Does not affect the fetcher. */
const PORTAL_PROGRESS_MS = 3_000;

/**
 * Keep the bar under 100% until the file event. A full-size progress tick is
 * what made Content Syncing show DOWNLOADING 100% before the cache record.
 */
function capReportBytes(bytes: number, total: number | null): number {
  if (!(bytes > 0)) return 0;
  if (total != null && Number.isFinite(total) && total > 1) {
    return Math.min(bytes, Math.floor(total) - 1);
  }
  return bytes;
}

/** One stat of the active pool object. Never lists or walks the pool directory. */
function readOnlyPoolObjectSize(fileName: string): number | null {
  const base = fileName.trim();
  if (!base || base.includes('..')) return null;
  const fs = getNodeFs();
  if (!fs) return null;
  const joined =
    base.includes('/') || base.includes('\\') ? base : `${MEDIA_POOL_PATH}/${base}`;
  try {
    const nodePath = toNodeSdPath(joined);
    if (!fs.existsSync(nodePath)) return null;
    const st = fs.statSync(nodePath);
    if (typeof st.isFile === 'function' && !st.isFile()) return null;
    const size = Number(st.size);
    return Number.isFinite(size) && size > 0 ? size : null;
  } catch {
    return null;
  }
}

export function mediaItemToAsset(item: SyncMediaItem): MediaAsset {
  const link = resolveMediaFileUrl(item.fileUrl);
  const name = cacheNameFor(link);
  const size =
    item.fileSize != null && Number(item.fileSize) > 0
      ? Number(item.fileSize)
      : undefined;
  const hash = parseAssetHash(item.checksum);
  const asset: MediaAsset = { name, link };
  if (size != null) asset.size = size;
  if (hash) asset.hash = hash;
  else {
    asset.changehint = item.mediaVersionId;
    asset.changeHint = item.mediaVersionId;
  }
  return asset;
}

async function resolvePoolPath(
  assetList: MediaAsset[],
  assetName: string,
): Promise<string | null> {
  if (!pool || !AssetPoolFilesClass) return null;
  try {
    const files = new AssetPoolFilesClass(pool, assetList);
    const path = await Promise.resolve(files.getPath(assetName));
    return path && String(path).length > 0 ? String(path) : null;
  } catch {
    return null;
  }
}

/**
 * BrightSign-safe media pool retain protection.
 * Replaces the `perform6-media` protection set — assets not in the list become
 * unprotected and reclaimable. Never touches `perform6-ota`.
 * Skips when a media fetch is active or retain list is empty (empty would wipe protection).
 */
export async function protectMediaPoolRetain(
  assets: MediaAsset[],
): Promise<boolean> {
  if (!isMediaAssetPoolAvailable() || !pool) return false;
  if (isMediaAssetPoolDownloadInProgress()) {
    console.info(
      '[Perform6] Media pool protectAssets skipped — download in progress',
    );
    return false;
  }
  if (assets.length === 0) {
    console.warn(
      '[Perform6] Media pool protectAssets skipped — empty retain list',
    );
    return false;
  }
  try {
    await Promise.resolve(pool.protectAssets(MEDIA_POOL_PROTECT_NAME, assets));
    console.info('[Perform6] Media pool protectAssets (retain)', {
      count: assets.length,
      pool: MEDIA_POOL_PATH,
    });
    return true;
  } catch (e) {
    console.warn(
      '[Perform6] Media pool protectAssets (retain) failed',
      e instanceof Error ? e.message : e,
    );
    return false;
  }
}

function isUnderMediaPoolPath(nodePath: string): boolean {
  const normalized = nodePath.replace(/\\/g, '/').toLowerCase();
  return (
    normalized.includes('/perform6-media-pool/') ||
    normalized.endsWith('/perform6-media-pool') ||
    normalized.includes('/sd:/perform6-media-pool/') ||
    normalized.includes('sd:/perform6-media-pool/')
  );
}

function isUnderOtaPoolPath(nodePath: string): boolean {
  const normalized = nodePath.replace(/\\/g, '/').toLowerCase();
  return normalized.includes('perform6-ota-pool');
}

/**
 * Resolve the on-disk AssetPool object path for one media asset (hash blob).
 * Returns a Node/BrightSign path string, or null.
 */
export async function resolveMediaPoolAssetPath(
  asset: MediaAsset,
): Promise<string | null> {
  if (!isMediaAssetPoolAvailable() || !pool || !AssetPoolFilesClass) return null;
  try {
    return await resolvePoolPath([asset], asset.name);
  } catch {
    return null;
  }
}

/**
 * After protectAssets(retain) has unprotected an evicted asset, delete its
 * pool hash object so SD space is freed immediately. Never touches OTA pool,
 * never runs during an active media fetch, never deletes outside media-pool.
 */
export async function deleteUnprotectedMediaPoolAsset(
  asset: MediaAsset,
  hintPath?: string | null,
): Promise<{ ok: boolean; path: string | null; reason?: string }> {
  if (isMediaAssetPoolDownloadInProgress()) {
    return { ok: false, path: null, reason: 'download-in-progress' };
  }
  const fs = getNodeFs();
  if (!fs) return { ok: false, path: null, reason: 'fs-unavailable' };

  let rawPath = hintPath?.trim() || null;
  if (!rawPath) {
    rawPath = await resolveMediaPoolAssetPath(asset);
  }
  if (!rawPath) return { ok: false, path: null, reason: 'pool-path-missing' };

  const result = await deleteUnprotectedMediaPoolPath(rawPath);
  if (result.ok) {
    console.info('[Perform6] Media pool hash deleted', {
      name: asset.name,
      path: result.path,
      detail: result.reason ?? 'deleted',
    });
  } else {
    console.warn('[Perform6] Media pool hash delete failed', {
      name: asset.name,
      path: result.path,
      reason: result.reason,
    });
  }
  return result;
}

/**
 * Delete a known media-pool hash object by path. Refuses OTA pool, dirs,
 * and anything outside perform6-media-pool. Safe during non-fetch windows.
 */
export async function deleteUnprotectedMediaPoolPath(
  rawPath: string,
): Promise<{ ok: boolean; path: string | null; reason?: string }> {
  if (isMediaAssetPoolDownloadInProgress()) {
    return { ok: false, path: null, reason: 'download-in-progress' };
  }
  const fs = getNodeFs();
  if (!fs) return { ok: false, path: null, reason: 'fs-unavailable' };
  if (!rawPath?.trim()) {
    return { ok: false, path: null, reason: 'pool-path-missing' };
  }

  const nodePath = toNodeSdPath(
    rawPath.startsWith('file://')
      ? rawPath.replace(/^file:\/\/\//i, '').replace(/^file:\/\//i, '')
      : rawPath,
  );
  if (isUnderOtaPoolPath(nodePath)) {
    return { ok: false, path: nodePath, reason: 'refused-ota-pool' };
  }
  if (!isUnderMediaPoolPath(nodePath)) {
    return { ok: false, path: nodePath, reason: 'path-outside-media-pool' };
  }

  try {
    if (!fs.existsSync(nodePath)) {
      return { ok: true, path: nodePath, reason: 'already-absent' };
    }
    const st = fs.statSync(nodePath);
    if (st.isDirectory()) {
      return { ok: false, path: nodePath, reason: 'refused-directory' };
    }
    fs.unlinkSync(nodePath);
    return { ok: true, path: nodePath };
  } catch (e) {
    const reason = e instanceof Error ? e.message : String(e);
    return { ok: false, path: nodePath, reason };
  }
}

export async function cancelMediaAssetPoolFetch(): Promise<void> {
  const target = activeFetch ?? fetcher;
  if (!target) return;
  try {
    await target.cancel();
  } catch {
    /* already idle */
  }
}

/**
 * Fetch media into SD:/perform6-media-pool via BrightSign AssetPoolFetcher.
 * Does not touch OTA paths or autorun OTA workers.
 */
export async function downloadMediaItemsViaAssetPool(
  items: SyncMediaItem[],
  onProgress?: (progress: SdDownloadProgress) => void | Promise<void>,
  options?: {
    manifest?: import('../shared/types').PlaybackManifest | null;
    onPoolReady?: (item: SyncMediaItem) => void;
  },
): Promise<{
  succeeded: string[];
  downloaded: string[];
  failed: string[];
  failureReasons: Record<string, string>;
  busy?: boolean;
}> {
  const succeeded: string[] = [];
  const downloaded: string[] = [];
  const failed: string[] = [];
  const failureReasons: Record<string, string> = {};

  if (items.length === 0) {
    return { succeeded, downloaded, failed, failureReasons };
  }

  if (isMediaAssetPoolDownloadInProgress()) {
    console.info('[Perform6] Media asset pool fetch skipped — download already in progress');
    return { succeeded, downloaded, failed, failureReasons, busy: true };
  }

  if (!isMediaAssetPoolAvailable() || !pool || !fetcher) {
    return { succeeded, downloaded, failed, failureReasons };
  }

  const byName = new Map<string, SyncMediaItem>();
  const assetList: MediaAsset[] = [];
  for (const item of items) {
    const asset = mediaItemToAsset(item);
    byName.set(asset.name, item);
    assetList.push(asset);
  }

  const already: SyncMediaItem[] = [];
  const needFetch: MediaAsset[] = [];
  const busyIds = new Set<string>();

  // Only skip when already in single store, or AssetPoolFiles resolves a real path.
  for (const asset of assetList) {
    const item = byName.get(asset.name)!;
    if (hasSdCachedMedia(item.mediaVersionId)) {
      already.push(item);
      succeeded.push(item.mediaVersionId);
      options?.onPoolReady?.(item);
      continue;
    }
    const marked = getMediaPoolPath(item.mediaVersionId);
    if (marked) {
      const verified = await resolvePoolPath(assetList, asset.name);
      if (verified) {
        markMediaPoolPath(item.mediaVersionId, verified);
        markSdDownloadConfirmed(item.mediaVersionId);
        already.push(item);
        succeeded.push(item.mediaVersionId);
        options?.onPoolReady?.(item);
        continue;
      }
      clearMediaPoolPathMarks([item.mediaVersionId]);
      clearSdCached([item.mediaVersionId]);
    }
    needFetch.push(asset);
  }

  if (already.length === items.length) {
    resetDownloadUiState();
    return { succeeded, downloaded, failed, failureReasons };
  }

  downloadInProgress = true;
  downloadStartedAtMs = Date.now();
  const runFetcher = recreateFetcher() ?? fetcher;
  if (!runFetcher) {
    downloadInProgress = false;
    downloadStartedAtMs = 0;
    return { succeeded, downloaded, failed, failureReasons };
  }
  activeFetch = runFetcher;

  const batchBytesTotal = items.reduce((sum, item) => {
    const n = item.fileSize != null ? Number(item.fileSize) : 0;
    return sum + (Number.isFinite(n) && n > 0 ? n : 0);
  }, 0);

  let completedFiles = already.length;
  let batchBytesDownloaded = already.reduce((sum, item) => {
    const n = item.fileSize != null ? Number(item.fileSize) : 0;
    return sum + (Number.isFinite(n) && n > 0 ? n : 0);
  }, 0);

  const updateUi = (
    current: SyncMediaItem | null,
    fileBytesDownloaded: number,
    fileBytesTotal: number | null,
    cachePath: string | null,
  ) => {
    const remaining = Math.max(0, batchBytesTotal - batchBytesDownloaded);
    setDownloadUiState({
      phase: 'downloading',
      currentLabel: current
        ? current.title?.trim() ||
          labelForMediaVersionId(options?.manifest ?? null, current.mediaVersionId)
        : null,
      completedFiles,
      totalFiles: items.length,
      cachePath,
      fileBytesDownloaded,
      fileBytesTotal,
      batchBytesDownloaded,
      batchBytesTotal: batchBytesTotal || null,
      etaSeconds: estimateEtaSeconds(remaining),
      retryInSeconds: null,
      statusMessage: null,
    });
  };

  const firstNeed = byName.get(needFetch[0]?.name ?? '') ?? null;
  // Local UI + Admin start signal (0 bytes). Stall watchdogs unchanged.
  updateUi(
    firstNeed,
    0,
    firstNeed?.fileSize != null ? Number(firstNeed.fileSize) : null,
    MEDIA_POOL_PATH,
  );
  if (firstNeed) {
    void onProgress?.({
      mediaVersionId: firstNeed.mediaVersionId,
      bytesDownloaded: 0,
      totalBytes:
        firstNeed.fileSize != null ? Number(firstNeed.fileSize) : null,
      status: 'start',
      doneCount: completedFiles,
      totalCount: items.length,
    });
  }

  // Start watchdog (45s, no events) then stall watchdog (5m quiet mid-download).
  let stallTimer: number | undefined;
  let stallReject: ((err: Error) => void) | null = null;
  let lastProgressBytes = 0;
  let lastProgressFile = '';
  let sawPoolActivity = false;
  let collectionFailureCode: number | null = null;
  let collectionFailureText: string | null = null;
  const startedReportIds = new Set<string>(
    firstNeed ? [firstNeed.mediaVersionId] : [],
  );
  /** File event said this asset finished. Not the same as a batch-end guess. */
  const completedIds = new Set<string>();
  const poolMarkedIds = new Set<string>();
  let activeFile: {
    item: SyncMediaItem;
    transferred: number;
    total: number | null;
    name: string;
  } | null = firstNeed
    ? {
        item: firstNeed,
        transferred: 0,
        total: firstNeed.fileSize != null ? Number(firstNeed.fileSize) : null,
        name: '',
      }
    : null;
  let progressTimer: number | undefined;

  const commitPoolFile = async (
    item: SyncMediaItem,
    assetName: string,
  ): Promise<boolean> => {
    if (poolMarkedIds.has(item.mediaVersionId)) return true;
    const poolPath = await resolvePoolPath(assetList, assetName);
    if (!poolPath) return false;
    markMediaPoolPath(item.mediaVersionId, poolPath);
    markSdDownloadConfirmed(item.mediaVersionId);
    poolMarkedIds.add(item.mediaVersionId);
    emitSdCacheProgress({
      status: 'realizing',
      url: resolveMediaFileUrl(item.fileUrl),
      name: assetName,
      mediaVersionId: item.mediaVersionId,
      destPath: poolPath,
      bytesDownloaded: item.fileSize != null ? Number(item.fileSize) : 0,
      bytesTotal: item.fileSize != null ? Number(item.fileSize) : undefined,
    });
    return true;
  };

  const confirmPromises: Promise<void>[] = [];

  const confirmCachedFile = async (item: SyncMediaItem, assetName: string) => {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      if (await commitPoolFile(item, assetName)) return true;
      await new Promise((resolve) => window.setTimeout(resolve, 250));
    }
    return false;
  };

  const publishActiveBytes = () => {
    const current = activeFile;
    if (!current || completedIds.has(current.item.mediaVersionId)) return;
    let bytes = current.transferred;
    if (!(bytes > 0) && current.name) {
      bytes = readOnlyPoolObjectSize(current.name) ?? 0;
    }
    if (!(bytes > 0)) return;
    const reported = capReportBytes(bytes, current.total);
    if (!(reported > 0)) return;
    updateUi(
      current.item,
      reported,
      current.total,
      current.name ? `${MEDIA_POOL_PATH}/${current.name}` : MEDIA_POOL_PATH,
    );
    void onProgress?.({
      mediaVersionId: current.item.mediaVersionId,
      bytesDownloaded: reported,
      totalBytes: current.total,
      status: 'progress',
      doneCount: completedFiles,
      totalCount: items.length,
    });
  };

  const clearStallTimer = () => {
    if (stallTimer != null) {
      window.clearTimeout(stallTimer);
      stallTimer = undefined;
    }
  };

  const armWatchdog = (ms: number, message: string) => {
    clearStallTimer();
    stallTimer = window.setTimeout(() => {
      void cancelMediaAssetPoolFetch();
      stallReject?.(new Error(message));
    }, ms);
  };

  const armStartWatchdog = () => {
    armWatchdog(
      POOL_START_MS,
      `Asset pool start hang — no progress in ${POOL_START_MS / 1000}s (path=${MEDIA_POOL_PATH})`,
    );
  };

  const armStallWatchdog = () => {
    armWatchdog(
      POOL_STALL_MS,
      `Asset pool stall — no progress in ${POOL_STALL_MS / 1000}s (path=${MEDIA_POOL_PATH})`,
    );
  };

  const notePoolActivity = () => {
    if (!sawPoolActivity) {
      sawPoolActivity = true;
      console.info('[Perform6] Media asset pool first event — download active');
    }
    armStallWatchdog();
  };

  const bumpStallOnBytes = (fileName: string, bytes: number) => {
    if (fileName !== lastProgressFile) {
      lastProgressFile = fileName;
      lastProgressBytes = -1;
    }
    if (bytes <= lastProgressBytes) return;
    lastProgressBytes = bytes;
    notePoolActivity();
  };

  try {
    console.info('[Perform6] Media asset pool protectAssets…', {
      assets: assetList.length,
      pool: MEDIA_POOL_PATH,
    });
    try {
      await Promise.race([
        Promise.resolve(
          pool.protectAssets(MEDIA_POOL_PROTECT_NAME, assetList),
        ),
        new Promise<never>((_, reject) => {
          window.setTimeout(() => {
            reject(
              new Error(
                `Asset pool protectAssets hang — ${POOL_PROTECT_MS / 1000}s (path=${MEDIA_POOL_PATH})`,
              ),
            );
          }, POOL_PROTECT_MS);
        }),
      ]);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      if (msg.includes('protectAssets hang')) throw e;
      console.warn('[Perform6] protectAssets failed (continuing fetch)', msg);
    }

    const onFile = (event: FileEvent) => {
      const detail = eventDetail(event);
      const name = String(detail.filename ?? '');
      const item = resolvePoolEventItem(detail, byName, needFetch);
      if (!item) {
        const collectionCode = detail.responseCode;
        const collectionOk =
          collectionCode === 200 || collectionCode === 226 || collectionCode === 0;
        if (!collectionOk && collectionCode != null) {
          collectionFailureCode = collectionCode;
          collectionFailureText =
            detail.error || detail.failureReason || `collection code ${collectionCode}`;
        }
        console.info('[Perform6] Media asset pool collection event', {
          type: detail.type ?? event.type ?? null,
          filename: name || null,
          index: detail.index ?? null,
          responseCode: detail.responseCode ?? null,
          error: detail.error ?? detail.failureReason ?? null,
        });
        return;
      }
      lastProgressFile = item.fileUrl ? cacheNameFor(resolveMediaFileUrl(item.fileUrl)) : name;
      lastProgressBytes = -1;
      notePoolActivity();
      const code = detail.responseCode;
      // A resumed HTTP transfer can report 206. Give it the same pool-path
      // check as a full response. Playable still requires file verification.
      const ok = code === 200 || code === 206 || code === 226 || code === 0;
      const partialContentError = code === 206 ? detail.error || 'Partial content' : null;
      if (ok) {
        const finishedAsset = needFetch.find(
          (asset) => byName.get(asset.name)?.mediaVersionId === item.mediaVersionId,
        );
        confirmPromises.push(
          (async () => {
            const verified = finishedAsset
              ? await confirmCachedFile(item, finishedAsset.name)
              : false;
            if (!verified) {
              // The fetch may still finish writing. Batch end checks the path
              // and is the only place that reports this file as failed.
              if (partialContentError) failureReasons[item.mediaVersionId] = partialContentError;
              return;
            }
            if (completedIds.has(item.mediaVersionId)) return;
            completedIds.add(item.mediaVersionId);
            completedFiles += 1;
            if (item.fileSize != null && Number(item.fileSize) > 0) {
              batchBytesDownloaded += Number(item.fileSize);
            }
            // Pool object is staged only. Playable SUCCESS waits for AssetRealizer.
            void onProgress?.({
              mediaVersionId: item.mediaVersionId,
              bytesDownloaded: item.fileSize != null ? Number(item.fileSize) : 0,
              totalBytes: item.fileSize != null ? Number(item.fileSize) : null,
              status: 'realizing',
              doneCount: completedFiles,
              totalCount: items.length,
            });
            options?.onPoolReady?.(item);
            const nextAsset = needFetch.find((asset) => {
              const nextId = byName.get(asset.name)?.mediaVersionId;
              return Boolean(nextId && !completedIds.has(nextId));
            });
            const nextItem = nextAsset ? byName.get(nextAsset.name) : null;
            if (nextItem && !completedIds.has(nextItem.mediaVersionId)) {
              activeFile = {
                item: nextItem,
                transferred: 0,
                total: nextItem.fileSize != null ? Number(nextItem.fileSize) : null,
                name: nextAsset?.name ?? '',
              };
              updateUi(nextItem, 0, activeFile.total, MEDIA_POOL_PATH);
              if (!startedReportIds.has(nextItem.mediaVersionId)) {
                startedReportIds.add(nextItem.mediaVersionId);
                void onProgress?.({
                  mediaVersionId: nextItem.mediaVersionId,
                  bytesDownloaded: 0,
                  totalBytes: activeFile.total,
                  status: 'start',
                  doneCount: completedFiles,
                  totalCount: items.length,
                });
              }
            } else {
              activeFile = null;
            }
          })(),
        );
      } else {
        const reason =
          detail.error || `Asset fetch failed (code ${String(code ?? '?')})`;
        if (isTransientMediaBusyError(reason, code)) {
          busyIds.add(item.mediaVersionId);
          console.info('[Perform6] AssetPool busy — leaving file for the active fetcher', {
            mediaVersionId: item.mediaVersionId,
            reason,
          });
          return;
        }
        failureReasons[item.mediaVersionId] = reason;
        if (activeFile?.item.mediaVersionId === item.mediaVersionId) {
          activeFile = null;
        }
        void onProgress?.({
          mediaVersionId: item.mediaVersionId,
          bytesDownloaded: 0,
          totalBytes: item.fileSize != null ? Number(item.fileSize) : null,
          status: 'failed',
          doneCount: completedFiles,
          totalCount: items.length,
          errorMessage: failureReasons[item.mediaVersionId],
        });
      }
    };

    const onProgressEvent = (event: ProgressEvent) => {
      const detail = eventDetail(event);
      const item = resolvePoolEventItem(detail, byName, needFetch);
      if (!item) return;
      const name =
        String(detail.filename ?? '').trim() ||
        cacheNameFor(resolveMediaFileUrl(item.fileUrl));
      const transferred = Number(detail.currentFileTransferred ?? 0);
      const total =
        detail.currentFileTotal != null
          ? Number(detail.currentFileTotal)
          : item.fileSize != null
            ? Number(item.fileSize)
            : null;
      bumpStallOnBytes(name, transferred);
      if (!completedIds.has(item.mediaVersionId)) {
        activeFile = {
          item,
          transferred: transferred > 0 ? transferred : activeFile?.transferred ?? 0,
          total,
          name,
        };
      }
      // Per-file Admin start (reporting only — does not affect stall timers).
      if (!startedReportIds.has(item.mediaVersionId)) {
        startedReportIds.add(item.mediaVersionId);
        updateUi(item, 0, total, `${MEDIA_POOL_PATH}/${name}`);
        void onProgress?.({
          mediaVersionId: item.mediaVersionId,
          bytesDownloaded: 0,
          totalBytes: total,
          status: 'start',
          doneCount: completedFiles,
          totalCount: items.length,
        });
      }
    };

    boundFileListener = onFile;
    boundProgressListener = onProgressEvent;
    runFetcher.addEventListener('fileevent', onFile);
    runFetcher.addEventListener('progressevent', onProgressEvent);
    progressTimer = window.setInterval(publishActiveBytes, PORTAL_PROGRESS_MS);

    console.info('[Perform6] Media asset pool fetch start', {
      total: items.length,
      needFetch: needFetch.length,
      already: already.length,
      pool: MEDIA_POOL_PATH,
      startTimeoutSec: POOL_START_MS / 1000,
      origins: downloadOrigins(needFetch),
      hashed: needFetch.filter((asset) => Boolean(asset.hash)).length,
      sized: needFetch.filter((asset) => asset.size != null).length,
    });

    const startPromise = runFetcher.start(needFetch);
    const stallPromise = new Promise<never>((_, reject) => {
      stallReject = reject;
      armStartWatchdog();
    });

    try {
      await Promise.race([startPromise, stallPromise]);
    } finally {
      clearStallTimer();
      stallReject = null;
    }

    await Promise.all(confirmPromises);

    for (const asset of needFetch) {
      const item = byName.get(asset.name)!;
      const poolPath = await resolvePoolPath(assetList, asset.name);
      if (!poolPath) {
        if (busyIds.has(item.mediaVersionId)) {
          continue;
        }
        failed.push(item.mediaVersionId);
        failureReasons[item.mediaVersionId] =
          failureReasons[item.mediaVersionId] ??
          'Asset pool fetch finished but path missing';
        clearSdCached([item.mediaVersionId]);
        clearMediaPoolPathMarks([item.mediaVersionId]);
        continue;
      }
      // Record the backing object. media.ts realizes it under its .mp4 asset name
      // before declaring the item playable.
      markMediaPoolPath(item.mediaVersionId, poolPath);
      markSdDownloadConfirmed(item.mediaVersionId);
      delete failureReasons[item.mediaVersionId];
      succeeded.push(item.mediaVersionId);
      downloaded.push(item.mediaVersionId);
      emitSdCacheProgress({
        status: 'realizing',
        url: resolveMediaFileUrl(item.fileUrl),
        name: asset.name,
        mediaVersionId: item.mediaVersionId,
        destPath: poolPath,
        bytesDownloaded: item.fileSize != null ? Number(item.fileSize) : 0,
        bytesTotal: item.fileSize != null ? Number(item.fileSize) : undefined,
      });
    }
    emitSdCacheProgress({
      status: 'complete',
      doneCount: succeeded.length,
      totalCount: items.length,
    });
  } catch (e) {
    const rejected = e instanceof Error ? e.message : String(e);
    const nativeReason = await fetcherFailureReason(runFetcher);
    const detail = [
      rejected || null,
      nativeReason ? `native=${nativeReason}` : null,
      collectionFailureCode != null ? `collectionCode=${collectionFailureCode}` : null,
      collectionFailureText ? `collection=${collectionFailureText}` : null,
    ].filter(Boolean);
    const msg = detail.join(' | ') || 'Asset pool fetch failed';
    const busyAbort = isTransientMediaBusyError(msg, collectionFailureCode);
    console.warn('[Perform6] Media asset pool fetch failed', {
      reason: msg,
      pool: MEDIA_POOL_PATH,
      origins: downloadOrigins(needFetch),
    });
    await Promise.allSettled(confirmPromises);
    for (const asset of needFetch) {
      const item = byName.get(asset.name)!;
      if (!poolMarkedIds.has(item.mediaVersionId)) {
        const poolPath = await resolvePoolPath(assetList, asset.name);
        if (poolPath) {
          markMediaPoolPath(item.mediaVersionId, poolPath);
          markSdDownloadConfirmed(item.mediaVersionId);
          poolMarkedIds.add(item.mediaVersionId);
        }
      }
      if (poolMarkedIds.has(item.mediaVersionId)) {
        if (!succeeded.includes(item.mediaVersionId)) {
          succeeded.push(item.mediaVersionId);
          downloaded.push(item.mediaVersionId);
        }
        continue;
      }
      if (busyAbort || busyIds.has(item.mediaVersionId)) {
        continue;
      }
      if (!failureReasons[item.mediaVersionId]) {
        failureReasons[item.mediaVersionId] = msg;
      }
      if (!failed.includes(item.mediaVersionId)) failed.push(item.mediaVersionId);
      clearSdCached([item.mediaVersionId]);
      clearMediaPoolPathMarks([item.mediaVersionId]);
    }
    console.warn('[Perform6] Media asset pool fetch aborted — unfinished files marked failed', {
      reason: msg,
      completed: completedIds.size,
      ownErrors: failed.length,
    });
  } finally {
    clearStallTimer();
    if (progressTimer != null) {
      window.clearInterval(progressTimer);
      progressTimer = undefined;
    }
    detachFetcherListeners(runFetcher);
    downloadInProgress = false;
    downloadStartedAtMs = 0;
    activeFetch = null;
    resetDownloadUiState();
  }

  return {
    succeeded: [...new Set(succeeded)],
    downloaded: [...new Set(downloaded)],
    failed: [...new Set(failed)].filter((id) => !succeeded.includes(id)),
    failureReasons,
  };
}

export function clearMediaAssetPoolMarks(mediaVersionIds?: string[]): void {
  clearMediaPoolPathMarks(mediaVersionIds);
}

export function mediaPoolFileUrl(mediaVersionId: string): string | null {
  const path = getMediaPoolPath(mediaVersionId);
  return path ? toFileUrl(path) : null;
}
