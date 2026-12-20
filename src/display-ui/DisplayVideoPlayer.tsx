import { useEffect, useRef } from 'react';
import { useRuntimeStore } from '../stores/runtimeStore';
import { useVideoPlaybackTelemetry } from '../hooks/useVideoPlaybackTelemetry';
import { safeHtmlVideoSrc } from '../services/playbackSrc';
import { useHtmlPlaybackEncryption } from '../hooks/useHtmlPlaybackEncryption';
import { appendHdKeyLog } from '../services/hdKeyLog';
import { encryptionAssetId } from '../services/mediaEncryption';

interface DisplayVideoPlayerProps {
  src: string | null;
  label?: string;
  loop?: boolean;
  className?: string;
  /** Logical screen id for admin live preview (e.g. SCREEN_1). */
  screenKey?: string;
  mediaVersionId?: string | null;
  mediaTitle?: string | null;
  /** Fires once playback has produced frames. Callers can keep a still behind the player until then. */
  onPresented?: () => void;
}

export function DisplayVideoPlayer({
  src,
  label,
  loop: loopProp,
  className = '',
  screenKey,
  mediaVersionId,
  mediaTitle,
  onPresented,
}: DisplayVideoPlayerProps) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const paused = useRuntimeStore((s) => s.displayPaused);
  const muted = useRuntimeStore((s) => s.displayMuted);
  const volume = useRuntimeStore((s) => s.displayVolume);
  const restartNonce = useRuntimeStore((s) => s.displayRestartNonce);
  const storeLoop = useRuntimeStore((s) => s.displayVideoLoop);
  const storeMeta = useRuntimeStore((s) => s.displayPlaybackMeta);
  const setDisplayPaused = useRuntimeStore((s) => s.setDisplayPaused);
  const loop = loopProp ?? storeLoop;
  const safeSrc = safeHtmlVideoSrc(src);

  const resolvedScreenKey = screenKey ?? storeMeta?.screenKey ?? null;
  const resolvedMediaVersionId =
    mediaVersionId ?? storeMeta?.mediaVersionId ?? null;
  const resolvedTitle = mediaTitle ?? storeMeta?.title ?? label ?? null;
  const { encryption, playableSrc: playSrc } =
    useHtmlPlaybackEncryption(resolvedMediaVersionId, safeSrc);

  useVideoPlaybackTelemetry(
    videoRef,
    resolvedScreenKey
      ? {
          screenKey: resolvedScreenKey,
          mediaVersionId: resolvedMediaVersionId,
          title: resolvedTitle,
          path: playSrc,
          requestId: `html-${restartNonce}-${resolvedMediaVersionId ?? resolvedScreenKey}`,
        }
      : null,
    Boolean(playSrc && resolvedScreenKey),
  );

  useEffect(() => {
    const video = videoRef.current;
    if (!video || !playSrc) return;

    // BrightSign reads these attributes only before src is assigned.
    // The key stays in process memory and is cleared when the source changes.
    video.removeAttribute('src');
    if (encryption) {
      video.setAttribute('EncryptionAlgorithm', encryption.algorithm);
      video.setAttribute('EncryptionKey', encryption.keyAndIvHex);
    } else {
      video.removeAttribute('EncryptionAlgorithm');
      video.removeAttribute('EncryptionKey');
    }
    video.src = playSrc;
    const playback = useRuntimeStore.getState();
    video.muted = playback.displayMuted;
    video.volume = playback.displayVolume;
    video.load();
    if (playback.displayPaused) video.pause();
    else void video.play().catch(() => {});

    return () => {
      video.pause();
      video.removeAttribute('src');
      video.removeAttribute('EncryptionAlgorithm');
      video.removeAttribute('EncryptionKey');
      video.load();
    };
  }, [encryption?.algorithm, encryption?.keyAndIvHex, playSrc]);

  useEffect(() => {
    const video = videoRef.current;
    if (!video || !playSrc) return;

    const markPresented = () => {
      if (onPresented && video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA) {
        onPresented();
      }
    };
    const markVideoError = () => {
      const assetId = encryptionAssetId(resolvedMediaVersionId) || resolvedMediaVersionId;
      if (!assetId) return;
      appendHdKeyLog({ state: 'VIDEO_ERROR', asset: assetId });
      console.warn('[Perform6] MEDIA|HD_KEY|state=VIDEO_ERROR', {
        mediaVersionId: assetId,
        secretLogged: 0,
      });
      window.dispatchEvent(
        new CustomEvent('perform6-hd-video-error', {
          detail: { mediaVersionId: assetId },
        }),
      );
    };
    video.addEventListener('playing', markPresented);
    video.addEventListener('error', markVideoError);
    if (!video.paused && video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA) markPresented();
    return () => {
      video.removeEventListener('playing', markPresented);
      video.removeEventListener('error', markVideoError);
    };
  }, [onPresented, playSrc, resolvedMediaVersionId]);

  useEffect(() => {
    const video = videoRef.current;
    if (!video || !playSrc) return;

    if (paused) video.pause();
    else void video.play().catch(() => {});
  }, [paused, playSrc]);

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;

    video.muted = muted;
    video.volume = volume;
  }, [muted, volume, playSrc]);

  useEffect(() => {
    const video = videoRef.current;
    if (!video?.hasAttribute('src')) return;

    video.currentTime = 0;
    if (!paused) void video.play().catch(() => {});
  }, [restartNonce, paused, playSrc]);

  useEffect(() => {
    const video = videoRef.current;
    if (!video || loop) return;

    const onEnded = () => {
      video.pause();
      setDisplayPaused(true);
      // Touch Full Program (and any non-loop display play) can return to menu via this hook.
      useRuntimeStore.getState().displayVideoEndedHandler?.();
    };

    video.addEventListener('ended', onEnded);
    return () => video.removeEventListener('ended', onEnded);
  }, [loop, setDisplayPaused, playSrc]);

  return (
    <div className={`p6-display-player relative h-full min-h-[12rem] overflow-hidden bg-black ${className}`}>
      {safeSrc ? (
        <video
          ref={videoRef}
          key={safeSrc}
          className="h-full w-full object-cover"
          autoPlay
          muted={muted}
          loop={loop}
          playsInline
        />
      ) : (
        <div className="flex h-full flex-col items-center justify-center gap-1 px-4 text-center text-sm text-slate-500">
          <span>No playable video</span>
          <span className="text-xs text-slate-600">
            Assignment missing, or media not cached yet — Sync Now
          </span>
        </div>
      )}
    </div>
  );
}
