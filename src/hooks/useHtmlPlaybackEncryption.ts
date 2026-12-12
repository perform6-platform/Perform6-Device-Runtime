import { useEffect, useState } from 'react';
import { runtimeConfig } from '../config/runtime';
import {
  encryptionAssetId,
  htmlPlaybackEncryption,
  restoreHtmlPlaybackKey,
} from '../services/mediaEncryption';
import { toBrightSignSdPath } from '../services/playbackSrc';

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
    void restoreHtmlPlaybackKey(encryptedId).then((result) => {
      if (!active) return;
      if (result === 'ready') {
        refreshEncryption((value) => value + 1);
      } else if (result !== 'not-encrypted') {
        console.warn('[Perform6] MEDIA|HTML_KEY_RESTORE', { mediaVersionId: encryptedId, reason: result });
      }
    });
    return () => { active = false; };
  }, [encryptedId, needsKey, src]);

  return { encryption, playableSrc: needsKey ? null : src };
}
