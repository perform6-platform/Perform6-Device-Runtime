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
  }, [videoSrc]);

  const showDownloadCard = downloadUi.phase !== 'idle' && !videoPresented;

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
