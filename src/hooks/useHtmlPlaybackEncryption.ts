import { useEffect, useState } from 'react';
import { runtimeConfig } from '../config/runtime';
import { appendHdKeyLog } from '../services/hdKeyLog';
import {
  encryptionAssetId,
  htmlPlaybackEncryption,
  restoreHtmlPlaybackKey,
  restoreHtmlPlaybackKeyViaAutorun,
  type RestoreResult,
} from '../services/mediaEncryption';
import { toBrightSignSdPath } from '../services/playbackSrc';

export const HTML_KEY_RESTORE_MAX_ATTEMPTS = 6;
export const HTML_KEY_RESTORE_BACKOFF_MS = [1_000, 2_000, 4_000, 8_000, 8_000] as const;

export type HtmlKeyRestoreUiState = {
  mediaVersionId: string;
  phase: 'restoring' | 'ready' | 'exhausted';
  attempt: number;
  maxAttempts: number;
  reason?: string;
};

function restoreReason(result: RestoreResult): string {
  if (result === 'timeout') return 'TIMEOUT';
  if (result === 'key-missing') return 'KEY_MISSING';
  if (result === 'key-invalid') return 'KEY_INVALID';
  if (result === 'registry-unavailable') return 'REGISTRY_UNAVAILABLE';
  return result.toUpperCase().replace(/-/g, '_');
}

function publishRestoreState(detail: HtmlKeyRestoreUiState): void {
  window.dispatchEvent(new CustomEvent('perform6-hd-key-restore', { detail }));
}

/** Leave online RAM hits synchronous; defer opening ciphertext on a cold miss. */
export function useHtmlPlaybackEncryption(
  mediaVersionId: string | null | undefined,
  src: string | null,
) {
  const [, refreshEncryption] = useState(0);
  const encryption = htmlPlaybackEncryption(mediaVersionId);
  const restoreEnabled = !runtimeConfig.isSimulator &&
    (runtimeConfig.hardwareProfile === 'HD226' || runtimeConfig.hardwareProfile === 'XT2145');
  const encryptedId = restoreEnabled ? encryptionAssetId(mediaVersionId) : '';
  const needsKey = Boolean(encryptedId && !encryption);

  useEffect(() => {
    const refreshForMedia = (event: Event) => {
      const detail = (event as CustomEvent<{ mediaVersionId?: string }>).detail;
      if (detail?.mediaVersionId === mediaVersionId) {
        refreshEncryption((value) => value + 1);
      }
    };
    window.addEventListener('perform6-encryption-key-staged', refreshForMedia);
    window.addEventListener('perform6-encrypted-media-ready', refreshForMedia);
    return () => {
      window.removeEventListener('perform6-encryption-key-staged', refreshForMedia);
      window.removeEventListener('perform6-encrypted-media-ready', refreshForMedia);
    };
  }, [mediaVersionId]);

  useEffect(() => {
    if (!needsKey || !src || !toBrightSignSdPath(src).startsWith('SD:/')) return;
    let active = true;
    let timer: number | undefined;

    const runAttempt = (attempt: number) => {
      if (!active) return;
      publishRestoreState({
        mediaVersionId: encryptedId,
        phase: 'restoring',
        attempt,
        maxAttempts: HTML_KEY_RESTORE_MAX_ATTEMPTS,
      });
      void restoreHtmlPlaybackKey(encryptedId).then(async (directResult) => {
        if (!active) return;
        if (directResult !== 'ready' && runtimeConfig.hardwareProfile === 'HD226') {
          appendHdKeyLog({ state: 'DIRECT_RESTORE', asset: encryptedId, attempt, reason: directResult });
        }
        const result =
          directResult !== 'ready' && runtimeConfig.hardwareProfile === 'HD226'
            ? await restoreHtmlPlaybackKeyViaAutorun(encryptedId)
            : directResult;
        if (!active) return;
        if (result === 'ready') {
          appendHdKeyLog({
            state: 'READY',
            asset: encryptedId,
            attempt,
            maxAttempts: HTML_KEY_RESTORE_MAX_ATTEMPTS,
            source: directResult === 'ready' ? 'html-registry' : 'autorun-registry',
          });
          console.info('[Perform6] MEDIA|HD_KEY|state=READY', {
            mediaVersionId: encryptedId,
            attempt,
            secretLogged: 0,
          });
          publishRestoreState({
            mediaVersionId: encryptedId,
            phase: 'ready',
            attempt,
            maxAttempts: HTML_KEY_RESTORE_MAX_ATTEMPTS,
          });
          refreshEncryption((value) => value + 1);
          return;
        }
        if (result === 'not-encrypted') return;

        const reason = restoreReason(result);
        appendHdKeyLog({
          state: reason,
          asset: encryptedId,
          attempt,
          maxAttempts: HTML_KEY_RESTORE_MAX_ATTEMPTS,
        });
        console.warn('[Perform6] MEDIA|HTML_KEY_RESTORE', {
          mediaVersionId: encryptedId,
          reason: result,
          attempt,
        });

        if (attempt >= HTML_KEY_RESTORE_MAX_ATTEMPTS) {
          appendHdKeyLog({
            state: 'RETRY_EXHAUSTED',
            asset: encryptedId,
            attempt,
            reason,
          });
          publishRestoreState({
            mediaVersionId: encryptedId,
            phase: 'exhausted',
            attempt,
            maxAttempts: HTML_KEY_RESTORE_MAX_ATTEMPTS,
            reason,
          });
          return;
        }

        const delay = HTML_KEY_RESTORE_BACKOFF_MS[attempt - 1] ?? 8_000;
        timer = window.setTimeout(() => runAttempt(attempt + 1), delay);
      });
    };

    runAttempt(1);
    return () => {
      active = false;
      if (timer != null) window.clearTimeout(timer);
    };
  }, [encryptedId, needsKey, src]);

  return { encryption, playableSrc: needsKey ? null : src };
}
