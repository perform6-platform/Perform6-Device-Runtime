import { useEffect, type RefObject } from 'react';
import {
  clearScreenPlayback,
  reportScreenPlayback,
} from '../services/playbackTelemetry';
import { toBrightSignSdPath } from '../services/playbackSrc';

const REPORT_INTERVAL_MS = 2_000;

export interface VideoTelemetryIdentity {
  screenKey: string;
  mediaVersionId?: string | null;
  title?: string | null;
  /** Intended local file. Reported as the SD path in live preview. */
  path?: string | null;
  /** Play session id, same role as the native player's request id. */
  requestId?: string | null;
}

/**
 * HTML5 currentTime and duration are seconds. Some BrightSign widgets report
 * milliseconds, which is visible when the clock is already past the duration.
 */
function mediaClockMs(raw: number, durationSec: number | null): number {
  if (!Number.isFinite(raw) || raw <= 0) return 0;
  if (durationSec != null && durationSec > 0 && raw > durationSec + 1) {
    return Math.round(raw);
  }
  return Math.round(raw * 1000);
}

/**
 * Periodically samples a <video> element into the local telemetry registry.
 * Cheap local writes only — network flush is handled by RuntimeContext.
 */
export function useVideoPlaybackTelemetry(
  videoRef: RefObject<HTMLVideoElement | null>,
  identity: VideoTelemetryIdentity | null | undefined,
  enabled = true,
): void {
  const screenKey = identity?.screenKey;
  const mediaVersionId = identity?.mediaVersionId ?? null;
  const title = identity?.title ?? null;
  const path = identity?.path ?? null;
  const requestId = identity?.requestId ?? null;

  useEffect(() => {
    if (!enabled || !screenKey) return;

    const tick = () => {
      const video = videoRef.current;
      if (!video || !video.src) {
        clearScreenPlayback(screenKey);
        return;
      }

      const durationSec =
        Number.isFinite(video.duration) && video.duration > 0 ? video.duration : null;
      const localPath = toBrightSignSdPath(path || video.currentSrc || video.src);

      const decodeW = video.videoWidth || 0;
      const decodeH = video.videoHeight || 0;
      reportScreenPlayback({
        screenKey,
        mediaVersionId,
        title,
        positionMs: mediaClockMs(video.currentTime || 0, durationSec),
        durationMs: durationSec == null ? null : mediaClockMs(durationSec, null),
        isPlaying: !video.paused && !video.ended,
        output: decodeW > 0 ? `${decodeW}x${decodeH}` : `${window.innerWidth}x${window.innerHeight}`,
        source: 'HTML_UI',
        requestId: requestId ?? `html-${screenKey}`,
        stage: video.ended ? 'ended' : video.paused ? 'paused' : 'playing',
        path: localPath || null,
        updatedAt: new Date().toISOString(),
      });
    };

    tick();
    const id = window.setInterval(tick, REPORT_INTERVAL_MS);
    return () => {
      window.clearInterval(id);
      clearScreenPlayback(screenKey);
    };
  }, [enabled, mediaVersionId, path, requestId, screenKey, title, videoRef]);
}
