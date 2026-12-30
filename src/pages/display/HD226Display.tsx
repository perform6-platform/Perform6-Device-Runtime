import { useEffect, useState } from 'react';
import { DisplayVideoPlayer } from '../../display-ui';
import { DownloadProgressOverlay } from '../../components/home';
import { findScreenForClusterMember, getCurrentVideo } from '../../services/playback';
import { useOfflineVideoSrc } from '../../hooks/useOfflineVideoSrc';
import { runtimeConfig, CLUSTER_MEMBERS } from '../../config/runtime';
import { useRuntime } from '../../hooks/useRuntime';
import {
  getDownloadUiState,
  subscribeDownloadUi,
  type DownloadUiState,
} from '../../services/downloadProgress';
import type { HtmlKeyRestoreUiState } from '../../hooks/useHtmlPlaybackEncryption';
import perform6Logo from '../../assets/Perform6-approved-logo.svg';

/**
 * Production HD226 surface — fullscreen playback for the baked
 * VITE_CLUSTER_MEMBER (DEVICE_A…J). One SD package = one cluster player.
 *
 * Until the assigned file is actually playing, the approved logo stays up
 * and the same corner download card used on XT shows progress.
 */
export default function HD226Display() {
  const { store } = useRuntime();
  const manifest = store.playbackState.manifest;
  const member = runtimeConfig.clusterMember;
  const [downloadUi, setDownloadUi] = useState<DownloadUiState>(getDownloadUiState);
  const [videoPresented, setVideoPresented] = useState(false);
  const [restoreUi, setRestoreUi] = useState<HtmlKeyRestoreUiState | null>(null);

  const screen = manifest
    ? findScreenForClusterMember(manifest, member)
    : undefined;
  const video = getCurrentVideo(screen);
  const offlineSrc = useOfflineVideoSrc(video?.id, video?.url);
  const videoSrc = offlineSrc;
  const screenKey =
    screen?.displayTarget ??
    `SCREEN_${CLUSTER_MEMBERS.indexOf(member) + 1}`;

  useEffect(() => subscribeDownloadUi(setDownloadUi), []);

  useEffect(() => {
    setVideoPresented(false);
    setRestoreUi(null);
  }, [videoSrc, video?.id]);

  useEffect(() => {
    const onRestore = (event: Event) => {
      const detail = (event as CustomEvent<HtmlKeyRestoreUiState>).detail;
      if (!detail?.mediaVersionId || detail.mediaVersionId !== video?.id) return;
      setRestoreUi(detail);
    };
    const onVideoError = (event: Event) => {
      const detail = (event as CustomEvent<{ mediaVersionId?: string }>).detail;
      if (!detail?.mediaVersionId || detail.mediaVersionId !== video?.id) return;
      setRestoreUi({
        mediaVersionId: detail.mediaVersionId,
        phase: 'exhausted',
        attempt: 0,
        maxAttempts: 0,
        reason: 'VIDEO_ERROR',
      });
    };
    window.addEventListener('perform6-hd-key-restore', onRestore);
    window.addEventListener('perform6-hd-video-error', onVideoError);
    return () => {
      window.removeEventListener('perform6-hd-key-restore', onRestore);
      window.removeEventListener('perform6-hd-video-error', onVideoError);
    };
  }, [video?.id]);

  const showDownloadCard = !store.playbackRestricted && downloadUi.phase !== 'idle' && !videoPresented;
  const showRestoreCard = Boolean(restoreUi && !videoPresented && restoreUi.phase !== 'ready');

  return (
    <main className="relative flex h-full w-full flex-col bg-black">
      <section className="flex h-full w-full items-center justify-center bg-black">
        <img
          src={perform6Logo}
          alt="Perform6"
          className="h-auto w-[min(44vw,1680px)] object-contain"
          draggable={false}
        />
      </section>
      {videoSrc ? (
        <div
          className={
            videoPresented
              ? 'absolute inset-0 z-10'
              : 'pointer-events-none absolute inset-0 z-10 opacity-0'
          }
        >
          <DisplayVideoPlayer
            src={videoSrc}
            loop
            screenKey={screenKey}
            mediaVersionId={video?.id ?? null}
            mediaTitle={video?.title ?? null}
            onPresented={() => setVideoPresented(true)}
          />
        </div>
      ) : null}
      {showRestoreCard && restoreUi ? (
        <aside
          aria-live="polite"
          style={{
            position: 'absolute',
            left: '1.25rem',
            bottom: '1.25rem',
            zIndex: 30,
            maxWidth: 'min(28rem, calc(100% - 2.5rem))',
            padding: '0.85rem 1rem',
            borderRadius: 12,
            border: '1px solid rgba(255,255,255,0.14)',
            background: 'rgba(8, 18, 32, 0.88)',
            color: '#fff',
            pointerEvents: 'none',
          }}
        >
          <p style={{ margin: 0, fontSize: '0.72rem', letterSpacing: '0.04em', color: '#7eb8ff' }}>
            {restoreUi.phase === 'restoring' ? 'RESTORING PLAYBACK KEY' : 'PLAYBACK KEY UNAVAILABLE'}
          </p>
          <p style={{ margin: '0.35rem 0 0', fontSize: '0.9rem' }}>
            {restoreUi.phase === 'restoring'
              ? `Restoring playback key… ${restoreUi.attempt}/${restoreUi.maxAttempts}`
              : `${restoreUi.reason ?? 'RETRY_EXHAUSTED'} · ${restoreUi.mediaVersionId}`}
          </p>
        </aside>
      ) : null}
      {showDownloadCard ? (
        <DownloadProgressOverlay
          ui={downloadUi}
          programsReadyCount={0}
          programsTotalCount={0}
        />
      ) : null}
    </main>
  );
}
