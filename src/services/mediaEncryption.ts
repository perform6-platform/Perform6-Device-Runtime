import { getSharedMessagePort } from '../platform/bsMessagePort';
import type { SyncMediaItem } from '../shared/types/api';

const META_KEY = 'perform6-encrypted-media-v1';
const REGISTRY_SECTION = 'perform6_media_keys';

type EncryptionMap = Record<string, { algorithm: 'AesCtr' }>;

type HtmlPlaybackEncryption = {
  algorithm: 'AesCtr';
  /** BrightSign HTML video expects the 128-bit key followed by the 128-bit IV. */
  keyAndIvHex: string;
};

// Intentionally process-memory only. BrightSign's HTML video element needs the
// material while opening an encrypted file, but it must never enter Chromium
// storage or logs.
const htmlPlaybackKeys = new Map<string, HtmlPlaybackEncryption>();

export type RestoreResult =
  | 'ready'
  | 'not-encrypted'
  | 'key-missing'
  | 'key-invalid'
  | 'registry-unavailable'
  | 'timeout';
const pendingPlaybackKeyReads = new Map<string, Promise<RestoreResult>>();
export const REGISTRY_READ_TIMEOUT_MS = 5_000;

type BrightSignRegistry = { read(section: string, key: string): Promise<string> };

function openRegistry(): BrightSignRegistry | null {
  const { require } = globalThis as { require?: (id: string) => unknown };
  if (typeof require !== 'function') return null;
  const Registry = require('@brightsign/registry');
  if (typeof Registry !== 'function') return null;
  const registry = new (Registry as new () => BrightSignRegistry)();
  return typeof registry.read === 'function' ? registry : null;
}

function validId(value: string): boolean {
  return /^[a-zA-Z0-9_-]{1,80}$/.test(value);
}

function validHex16(value: string): boolean {
  return /^[a-fA-F0-9]{32}$/.test(value);
}

function readMap(): EncryptionMap {
  try {
    const raw = localStorage.getItem(META_KEY);
    return raw ? (JSON.parse(raw) as EncryptionMap) : {};
  } catch {
    return {};
  }
}

function writeMap(map: EncryptionMap): void {
  localStorage.setItem(META_KEY, JSON.stringify(map));
}

/**
 * Install device-delivered keys into native registry. No key is persisted in
 * Chromium storage or logged. This does not touch playback, SD, OTA, or boot.
 */
export function stageEncryptedMediaKeys(items: SyncMediaItem[]): void {
  const port = getSharedMessagePort();
  const map = readMap();
  for (const item of items) {
    const encryption = item.encryption;
    if (!encryption) {
      continue;
    }
    if (
      encryption.algorithm !== 'AesCtr' ||
      !validId(item.mediaVersionId) ||
      !validHex16(encryption.keyHex) ||
      !validHex16(encryption.ivHex)
    ) {
      console.warn('[Perform6] MEDIA|KEY_STAGE|state=rejected|secretLogged=0', {
        mediaVersionId: item.mediaVersionId,
        controlPort: Boolean(port),
      });
      continue;
    }
    htmlPlaybackKeys.set(item.mediaVersionId, {
      algorithm: 'AesCtr',
      keyAndIvHex: encryption.keyHex + encryption.ivHex,
    });
    window.dispatchEvent(
      new CustomEvent('perform6-encryption-key-staged', {
        detail: { mediaVersionId: item.mediaVersionId },
      }),
    );
    if (!port) {
      console.warn('[Perform6] MEDIA|KEY_STAGE|state=rejected|secretLogged=0', {
        mediaVersionId: item.mediaVersionId,
        controlPort: false,
      });
      encryption.keyHex = '';
      encryption.ivHex = '';
      continue;
    }
    try {
      port.PostBSMessage({
        type: 'p6-media-key-store',
        assetId: item.mediaVersionId,
        algorithm: 'AesCtr',
        keyHex: encryption.keyHex,
        ivHex: encryption.ivHex,
      });
      console.info('[Perform6] MEDIA|KEY_STAGE|state=sent|secretLogged=0', {
        mediaVersionId: item.mediaVersionId,
      });
    } catch {
      console.warn('[Perform6] MEDIA|KEY_STAGE|state=failed|secretLogged=0', {
        mediaVersionId: item.mediaVersionId,
      });
    } finally {
      encryption.keyHex = '';
      encryption.ivHex = '';
    }
  }
  writeMap(map);
}

export function encryptionAssetId(mediaVersionId: string | null | undefined): string {
  if (!mediaVersionId) return '';
  return readMap()[mediaVersionId]?.algorithm === 'AesCtr' ? mediaVersionId : '';
}

export function htmlPlaybackEncryption(
  mediaVersionId: string | null | undefined,
): HtmlPlaybackEncryption | null {
  const id = encryptionAssetId(mediaVersionId);
  return id ? htmlPlaybackKeys.get(id) ?? null : null;
}

function registryErrorText(error: unknown): string {
  if (error && typeof error === 'object' && 'message' in error) {
    return String((error as { message?: unknown }).message ?? '');
  }
  return '';
}

function registryErrorCode(error: unknown): string {
  if (error && typeof error === 'object' && 'code' in error) {
    return String((error as { code?: unknown }).code ?? '');
  }
  return '';
}

function registryErrorLooksMissing(error: unknown): boolean {
  return /not[\s_-]?found|no such|does not exist|missing key|\bempty\b/i.test(
    registryErrorText(error),
  );
}

function readRegistryWithTimeout(
  registry: BrightSignRegistry,
  section: string,
  key: string,
): Promise<string> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      const timeout = new Error('timeout');
      (timeout as Error & { code?: string }).code = 'TIMEOUT';
      reject(timeout);
    }, REGISTRY_READ_TIMEOUT_MS);
    registry.read(section, key).then(
      (value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

function parseRegistryKey(raw: string): HtmlPlaybackEncryption | null {
  try {
    const record = JSON.parse(raw);
    if (
      record?.version !== 1 ||
      record.algorithm !== 'AesCtr' ||
      typeof record.keyHex !== 'string' ||
      typeof record.ivHex !== 'string' ||
      !validHex16(record.keyHex) ||
      !validHex16(record.ivHex) ||
      record.keyHex.slice(0, 16).toLowerCase() === record.keyHex.slice(16).toLowerCase()
    ) return null;
    return { algorithm: 'AesCtr', keyAndIvHex: record.keyHex + record.ivHex };
  } catch {
    return null;
  }
}

/** Rehydrate only the selected encrypted asset. No network, bridge, or writes. */
export function restoreHtmlPlaybackKey(mediaVersionId: string): Promise<RestoreResult> {
  if (!validId(mediaVersionId) || !encryptionAssetId(mediaVersionId)) {
    return Promise.resolve('not-encrypted');
  }
  if (htmlPlaybackKeys.has(mediaVersionId)) return Promise.resolve('ready');
  const pending = pendingPlaybackKeyReads.get(mediaVersionId);
  if (pending) return pending;

  const request = Promise.resolve().then(async (): Promise<RestoreResult> => {
    const isCurrent = () =>
      pendingPlaybackKeyReads.get(mediaVersionId) === request &&
      Boolean(encryptionAssetId(mediaVersionId));
    if (!isCurrent()) return 'not-encrypted';
    if (htmlPlaybackKeys.has(mediaVersionId)) return 'ready';

    let raw: string;
    try {
      const registry = openRegistry();
      if (!registry) return 'registry-unavailable';
      raw = await readRegistryWithTimeout(
        registry,
        REGISTRY_SECTION,
        `asset_${mediaVersionId.toLowerCase()}`,
      );
    } catch (error) {
      // Firmware errors may contain the underlying input; never log them.
      if (!isCurrent()) return 'not-encrypted';
      if (htmlPlaybackKeys.has(mediaVersionId)) return 'ready';
      if (registryErrorCode(error) === 'TIMEOUT' || registryErrorText(error) === 'timeout') {
        return 'timeout';
      }
      return registryErrorLooksMissing(error) ? 'key-missing' : 'registry-unavailable';
    }

    if (!isCurrent()) return 'not-encrypted';
    // A successful online sync always wins, even if the registry returned later.
    if (htmlPlaybackKeys.has(mediaVersionId)) return 'ready';
    if (raw == null || raw === '') return 'key-missing';
    const material = parseRegistryKey(raw);
    if (!material) return 'key-invalid';
    htmlPlaybackKeys.set(mediaVersionId, material);
    return 'ready';
  }).finally(() => {
    if (pendingPlaybackKeyReads.get(mediaVersionId) === request) {
      pendingPlaybackKeyReads.delete(mediaVersionId);
    }
  });
  pendingPlaybackKeyReads.set(mediaVersionId, request);
  return request;
}

/** Mark only after AssetPool download and realization have both succeeded. */
export function markEncryptedMediaCached(mediaVersionId: string): void {
  if (!validId(mediaVersionId)) return;
  const map = readMap();
  const alreadyMarked = map[mediaVersionId]?.algorithm === 'AesCtr';
  map[mediaVersionId] = { algorithm: 'AesCtr' };
  writeMap(map);
  if (alreadyMarked) return;
  window.dispatchEvent(
    new CustomEvent('perform6-encrypted-media-ready', {
      detail: { mediaVersionId },
    }),
  );
}

export function clearEncryptedMediaCached(mediaVersionIds: string[]): void {
  if (mediaVersionIds.length === 0) return;
  const map = readMap();
  for (const id of mediaVersionIds) {
    delete map[id];
    htmlPlaybackKeys.delete(id);
    pendingPlaybackKeyReads.delete(id);
  }
  writeMap(map);
}

export function encryptedCachedMediaVersionIds(confirmedIds: string[]): string[] {
  const confirmed = new Set(confirmedIds);
  return Object.keys(readMap()).filter((id) => confirmed.has(id));
}
