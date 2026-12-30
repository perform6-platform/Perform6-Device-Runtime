import { useCallback, useEffect, useRef, useState } from 'react';
import { HomeHeroVideo, DownloadProgressOverlay } from '../components/home';
import { useDisplayPlayback, useSync } from '../hooks/useRuntime';
import { useTouchVideos, getTouchSlotMedia } from '../hooks/useOfflineVideoSrc';
import { useTouchProgramGate } from '../hooks/useTouchProgramGate';
import { getSdCachedUrl } from '../services/sdCacheBridge';
import { useRuntimeStore } from '../stores/runtimeStore';
import { runtimeConfig } from '../config/runtime';
import { BluefinMasterFrame } from '../layout/BluefinMasterFrame';
import type { TouchPlaybackSlot } from '../services/playback';
import {
  registerRemoteCommandExecutor,
  type DeviceRemoteCommand,
} from '../services/remoteCommandBridge';
import {
  buildTouchCurrentContent,
  setTouchUiState,
  syncSessionClock,
} from '../services/touchUiTelemetry';
import {
  FullProgramContent,
  GlowCard,
  Logo,
  PhaseCardContent,
  PreGolfIcon,
  SessionModal,
  StartHereContent,
  VideoPlayingModal,
} from '../components/ui';
import { FULL_PROGRAM_ITEMS } from '../lib/fullProgram';
import { DEFAULT_VOLUME } from '../lib/displayVolumePrefs';
import { useInactivityTimeout } from '../hooks/useInactivityTimeout';
import { PHASE1_ITEMS } from '../lib/phase1';
import { PHASE2_ITEMS } from '../lib/phase2';
import {
  isTouchLoopingProgram,
  TOUCH_LOOP_SESSION_MS,
  type TouchProgramSource,
} from '../lib/touchSessionPolicy';
import type { P6Experience } from '../components/ui';
import { isGolfEdition } from '../config/experience';
import type { DownloadUiState } from '../services/downloadProgress';

function simOnlyFallback(url: string | null | undefined): string | null {
  if (!url) return null;
  return runtimeConfig.isSimulator ? url : null;
}

const START_HERE_ITEMS = [
  {
    title: 'Learn the 6-Step System',
    description: isGolfEdition
      ? 'All 6 Steps work together to improve golf performance.'
      : 'Understand how all 6 Steps work together to improve performance.',
  },
  {
    title: 'Complete your Safety Check',
    description: 'Identify movement limitations before training.',
  },
  {
    title: isGolfEdition ? 'Prepare your body for golf' : 'Prepare your body for training',
    description: 'Perform the Pre-Workout foam rolling sequence.',
  },
];

const OVERVIEW_IDLE_MS = 60_000;

function downloadCardPreview(): ActiveSession['source'] | null {
  if (!runtimeConfig.isSimulator || typeof window === 'undefined') return null;
  const requested = new URLSearchParams(window.location.search).get('p6DownloadPreview');
  if (!requested || !(requested in SESSION_EXPERIENCE)) return null;
  return requested as ActiveSession['source'];
}

const DOWNLOAD_CARD_PREVIEW_UI: DownloadUiState = {
  phase: 'downloading',
  currentLabel: 'Preparing program media',
  completedFiles: 2,
  totalFiles: 4,
  cachePath: null,
  fileBytesDownloaded: 1_331_433_472,
  fileBytesTotal: 2_147_483_648,
  batchBytesDownloaded: 3_221_225_472,
  batchBytesTotal: 5_368_709_120,
  etaSeconds: 180,
  retryInSeconds: null,
  statusMessage: 'Downloading video to device',
};

type ActiveSession = {
  source: TouchProgramSource;
  experience: P6Experience;
  videoSrc: string;
  /** Stable token so the 45-min timer only resets on a real new session start. */
  startedAt: number;
};

const SESSION_LABEL: Record<ActiveSession['source'], string> = {
  'start-here': 'Start Here',
  phase1: 'Phase 1',
  phase2: 'Phase 2',
  'full-program': 'Full Program',
};

const SESSION_EXPERIENCE: Record<ActiveSession['source'], P6Experience> = {
  'start-here': 'start-here',
  phase1: 'phase',
  phase2: 'phase',
  'full-program': 'full-program',
};

/** Simulator-only visual gate for the post-start / Return-to-Menu states. */
function initialVisualAuditSession(): ActiveSession | null {
  if (!runtimeConfig.isSimulator || typeof window === 'undefined') return null;
  const requested = new URLSearchParams(window.location.search).get('p6VisualSession');
  if (!requested || !(requested in SESSION_EXPERIENCE)) return null;
  const source = requested as ActiveSession['source'];
  return {
    source,
    experience: SESSION_EXPERIENCE[source],
    videoSrc: 'data:video/mp4;base64,',
    startedAt: Date.now(),
  };
}

export default function Home() {
  const previewDownloadSource = downloadCardPreview();
  const { playbackState, setDisplayVideoSrc } = useDisplayPlayback();
  const { runSyncNow } = useSync();
  const connectionStatus = useRuntimeStore((s) => s.connectionStatus);
  const resetDisplayControls = useRuntimeStore((s) => s.resetDisplayControls);
  const setDisplayVideoLoop = useRuntimeStore((s) => s.setDisplayVideoLoop);
  const setDisplayPaused = useRuntimeStore((s) => s.setDisplayPaused);
  const displayPaused = useRuntimeStore((s) => s.displayPaused);
  const setDisplayMuted = useRuntimeStore((s) => s.setDisplayMuted);
  const setDisplayVolume = useRuntimeStore((s) => s.setDisplayVolume);
  const setDisplayVideoEndedHandler = useRuntimeStore((s) => s.setDisplayVideoEndedHandler);
  const touchVideos = useTouchVideos(playbackState.manifest);
  const idleTelemetryMedia = getTouchSlotMedia(
    playbackState.manifest,
    'touch-default',
  );
  const {
    showDownloadOverlay,
    downloadUi,
    programsReadyCount,
    programsTotalCount,
    isSlotReady,
  } = useTouchProgramGate(playbackState.manifest, runSyncNow);
  const [startHereOpen, setStartHereOpen] = useState(false);
  const [phase1Open, setPhase1Open] = useState(false);
  const [phase2Open, setPhase2Open] = useState(false);
  const [fullProgramOpen, setFullProgramOpen] = useState(false);
  const [pendingDownloadSource, setPendingDownloadSource] = useState<ActiveSession['source'] | null>(null);
  const [activeSession, setActiveSession] = useState<ActiveSession | null>(
    initialVisualAuditSession,
  );

  const sessionOpen = activeSession !== null;
  const modalOpen = startHereOpen || phase1Open || phase2Open || fullProgramOpen;
  const overviewOpen = modalOpen && !sessionOpen;

  const closeOverview = useCallback(() => {
    setStartHereOpen(false);
    setPhase1Open(false);
    setPhase2Open(false);
    setFullProgramOpen(false);
  }, []);

  const openOverview = useCallback((source: ActiveSession['source']) => {
    setStartHereOpen(source === 'start-here');
    setPhase1Open(source === 'phase1');
    setPhase2Open(source === 'phase2');
    setFullProgramOpen(source === 'full-program');
  }, []);

  const isProgramReady = (source: ActiveSession['source']) =>
    isSlotReady(source) && Boolean({
      'start-here': touchVideos.startHere,
      phase1: touchVideos.phase1,
      phase2: touchVideos.phase2,
      'full-program': touchVideos.fullProgram,
    }[source]);

  const pendingDownloadReady = pendingDownloadSource
    ? isProgramReady(pendingDownloadSource)
    : false;

  useEffect(() => {
    if (!pendingDownloadSource || !pendingDownloadReady) return;
    const readySource = pendingDownloadSource;
    setPendingDownloadSource(null);
    openOverview(readySource);
  }, [openOverview, pendingDownloadReady, pendingDownloadSource]);

  useInactivityTimeout({
    enabled: overviewOpen,
    delayMs: OVERVIEW_IDLE_MS,
    onTimeout: closeOverview,
  });

  const returnToMainMenu = useCallback(() => {
    setActiveSession(null);
    resetDisplayControls();
    const idleMedia = getTouchSlotMedia(playbackState.manifest, 'touch-default');
    // After Clear SD Cache (or while refill runs) there is no local .mp4 —
    // do not push a stale/missing path into the LED bridge.
    if (!touchVideos.idle) {
      setDisplayVideoSrc(null);
      return;
    }
    if (
      !runtimeConfig.isSimulator &&
      (!idleMedia.mediaVersionId || !getSdCachedUrl(idleMedia.mediaVersionId))
    ) {
      setDisplayVideoSrc(null);
      return;
    }
    setDisplayVideoLoop(true);
    setDisplayPaused(false);
    setDisplayVideoSrc(touchVideos.idle, {
      screenKey: 'SCREEN_1',
      mediaVersionId: idleMedia.mediaVersionId,
      title: idleMedia.title,
      fallbackSrc: simOnlyFallback(idleMedia.url),
    });
  }, [
    playbackState.manifest,
    resetDisplayControls,
    setDisplayPaused,
    setDisplayVideoLoop,
    setDisplayVideoSrc,
    touchVideos.idle,
  ]);

  // Keep latest closer in a ref so timers / ended-handlers never re-subscribe on
  // sync or idle-URL changes (that previously reset the 45-min clock).
  const returnToMainMenuRef = useRef(returnToMainMenu);
  returnToMainMenuRef.current = returnToMainMenu;

  // Main menu only: DEFAULT (idle) on LED/HDMI. Never overwrite while a
  // program overview modal is open or a session is active — that was the
  // Golf-Default stuck command while Start Here was selected.
  useEffect(() => {
    if (sessionOpen || overviewOpen || pendingDownloadSource) return;
    const idleMedia = getTouchSlotMedia(playbackState.manifest, 'touch-default');
    if (!touchVideos.idle) {
      setDisplayVideoSrc(null);
      return;
    }
    if (
      !runtimeConfig.isSimulator &&
      (!idleMedia.mediaVersionId || !getSdCachedUrl(idleMedia.mediaVersionId))
    ) {
      setDisplayVideoSrc(null);
      return;
    }
    setDisplayVideoLoop(true);
    setDisplayPaused(false);
    setDisplayVideoSrc(touchVideos.idle, {
      screenKey: 'SCREEN_1',
      mediaVersionId: idleMedia.mediaVersionId,
      title: idleMedia.title,
      fallbackSrc: simOnlyFallback(idleMedia.url),
    });
  }, [
    sessionOpen,
    overviewOpen,
    pendingDownloadSource,
    playbackState.manifest,
    setDisplayPaused,
    setDisplayVideoLoop,
    setDisplayVideoSrc,
    touchVideos.idle,
  ]);

  useEffect(() => {
    return () => setDisplayVideoSrc(null);
  }, [setDisplayVideoSrc]);

  // Touch-only: Start Here / Phase 1 / Phase 2 loop for 45 minutes, then menu.
  // Deps are only session identity — NOT returnToMainMenu (avoids sync/URL resets).
  useEffect(() => {
    if (!activeSession || !isTouchLoopingProgram(activeSession.source)) return;

    const timer = window.setTimeout(() => {
      returnToMainMenuRef.current();
    }, TOUCH_LOOP_SESSION_MS);

    return () => window.clearTimeout(timer);
  }, [activeSession?.startedAt, activeSession?.source]);

  // Full Program plays once, but a pause with no interaction returns Home after 45 minutes.
  useEffect(() => {
    if (!activeSession || activeSession.source !== 'full-program' || !displayPaused) return;

    const timer = window.setTimeout(() => {
      returnToMainMenuRef.current();
    }, TOUCH_LOOP_SESSION_MS);

    return () => window.clearTimeout(timer);
  }, [activeSession?.startedAt, activeSession?.source, displayPaused]);

  // Touch-only: Full Program plays once — when HDMI video ends, return to menu.
  useEffect(() => {
    if (!activeSession || activeSession.source !== 'full-program') {
      setDisplayVideoEndedHandler(null);
      return;
    }

    setDisplayVideoEndedHandler(() => {
      returnToMainMenuRef.current();
    });

    return () => setDisplayVideoEndedHandler(null);
  }, [activeSession?.startedAt, activeSession?.source, setDisplayVideoEndedHandler]);

  const beginSession = (source: ActiveSession['source'], videoSrc: string | null) => {
    if (!videoSrc) return;
    const slot = source as TouchPlaybackSlot;
    const media = getTouchSlotMedia(playbackState.manifest, slot);
    if (
      !runtimeConfig.isSimulator &&
      (!media.mediaVersionId || !getSdCachedUrl(media.mediaVersionId))
    ) {
      return;
    }
    const startedAt = Date.now();
    resetDisplayControls();
    // Full Program: start each session at 50% so playback is never unexpectedly loud.
    if (source === 'full-program') {
      setDisplayVolume(DEFAULT_VOLUME);
      setDisplayMuted(false);
    }
    // Looping programs: loop until 45-min timer. Full Program: single play.
    setDisplayVideoLoop(isTouchLoopingProgram(source));
    setDisplayVideoSrc(videoSrc, {
      screenKey: 'SCREEN_1',
      mediaVersionId: media.mediaVersionId,
      title: media.title ?? SESSION_LABEL[source],
      fallbackSrc: simOnlyFallback(media.url),
    });
    setActiveSession({
      source,
      experience: SESSION_EXPERIENCE[source],
      videoSrc,
      startedAt,
    });
    closeOverview();
  };

  const beginSessionRef = useRef(beginSession);
  beginSessionRef.current = beginSession;
  const touchVideosRef = useRef(touchVideos);
  touchVideosRef.current = touchVideos;

  useEffect(() => {
    if (activeSession) {
      syncSessionClock({
        active: true,
        startedAt: activeSession.startedAt,
        paused: displayPaused,
      });
      const media = getTouchSlotMedia(playbackState.manifest, activeSession.source);
      setTouchUiState({
        playbackState: displayPaused ? 'PAUSED' : 'PLAYING',
        currentContent: buildTouchCurrentContent({
          slot: activeSession.source,
          title: media.title ?? SESSION_LABEL[activeSession.source],
          mediaVersionId: media.mediaVersionId,
          screenKey: 'SCREEN_1',
          sessionStartedAt: activeSession.startedAt,
        }),
      });
      return;
    }

    syncSessionClock({ active: false, startedAt: null, paused: false });

    if (modalOpen) {
      let slot = 'touch-default';
      if (startHereOpen) slot = 'start-here';
      else if (phase1Open) slot = 'phase1';
      else if (phase2Open) slot = 'phase2';
      else if (fullProgramOpen) slot = 'full-program';

      const media = getTouchSlotMedia(playbackState.manifest, slot as TouchPlaybackSlot);
      setTouchUiState({
        playbackState: 'MODAL',
        currentContent: buildTouchCurrentContent({
          slot,
          title: media.title ?? SESSION_LABEL[slot as ActiveSession['source']] ?? 'Overview',
          mediaVersionId: media.mediaVersionId,
          screenKey: 'SCREEN_1',
          sessionStartedAt: null,
        }),
      });
      return;
    }

    const idleMedia = getTouchSlotMedia(playbackState.manifest, 'touch-default');
    setTouchUiState({
      playbackState: 'MENU',
      currentContent: buildTouchCurrentContent({
        slot: 'touch-default',
        title: idleMedia.title ?? 'Main menu',
        mediaVersionId: idleMedia.mediaVersionId,
        screenKey: 'SCREEN_1',
        sessionStartedAt: null,
      }),
    });
  }, [
    activeSession,
    displayPaused,
    fullProgramOpen,
    modalOpen,
    phase1Open,
    phase2Open,
    playbackState.manifest,
    startHereOpen,
  ]);

  useEffect(() => {
    return registerRemoteCommandExecutor(async (command: DeviceRemoteCommand) => {
      switch (command.action) {
        case 'PAUSE':
          setDisplayPaused(true);
          break;
        case 'PLAY':
          setDisplayPaused(false);
          break;
        case 'TOGGLE_PAUSE':
          useRuntimeStore.getState().toggleDisplayPaused();
          break;
        case 'RETURN_TO_MENU':
          returnToMainMenuRef.current();
          closeOverview();
          break;
        case 'SELECT_TOUCH_SLOT': {
          const slot = command.slot;
          if (!slot) break;
          const videos = touchVideosRef.current;
          if (slot === 'touch-default') {
            returnToMainMenuRef.current();
            closeOverview();
            break;
          }
          const videoBySlot: Record<string, string | null> = {
            'start-here': videos.startHere,
            phase1: videos.phase1,
            phase2: videos.phase2,
            'full-program': videos.fullProgram,
          };
          const videoSrc = videoBySlot[slot];
          if (!videoSrc) break;
          beginSessionRef.current(slot as ActiveSession['source'], videoSrc);
          break;
        }
        default:
          break;
      }
    });
  }, [closeOverview, setDisplayPaused]);

  const handleStartHereOpen = () => {
    if (!isProgramReady('start-here')) {
      setPendingDownloadSource('start-here');
      return;
    }
    openOverview('start-here');
  };

  const handlePhase1Open = () => {
    if (!isProgramReady('phase1')) {
      setPendingDownloadSource('phase1');
      return;
    }
    openOverview('phase1');
  };

  const handlePhase2Open = () => {
    if (!isProgramReady('phase2')) {
      setPendingDownloadSource('phase2');
      return;
    }
    openOverview('phase2');
  };

  const handleFullProgramOpen = () => {
    if (!isProgramReady('full-program')) {
      setPendingDownloadSource('full-program');
      return;
    }
    openOverview('full-program');
  };

  const home = (
    <main
      className={`p6-home relative h-full w-full overflow-hidden${isGolfEdition ? ' p6-home--golf' : ''}`}
    >
      <HomeHeroVideo
        src={touchVideos.idle}
        paused={sessionOpen}
        overlay="home"
        mediaVersionId={idleTelemetryMedia.mediaVersionId}
        mediaTitle={idleTelemetryMedia.title ?? 'Main menu'}
      />

      <div className="p6-home__grid">
        <Logo className="p6-home__logo" />

        <GlowCard
          experience="start-here"
          className="p6-home__start-here"
          onClick={handleStartHereOpen}
          data-download-pending={!isSlotReady('start-here') || undefined}
          aria-label={isSlotReady('start-here') ? 'Start Here' : 'Start Here — downloading'}
        >
          <StartHereContent
            title="Start Here"
            bullets="The 6-Step System · Safety Check · Pre-Workout"
            description={isGolfEdition
              ? 'Learn the system. Check your movement. Foam roll.'
              : 'Learn the system. Check movement. Prepare for training.'}
            duration="5–10 minutes"
            titleIcon={isGolfEdition ? <PreGolfIcon className="p6-pre-golf-icon--home" /> : undefined}
          />
        </GlowCard>

        <div className="p6-home__divider">
          <div className="p6-home__divider-track p6-home__divider-track--left">
            <span className="p6-heading p6-home__divider-ghost" aria-hidden>
              Self-Guided
            </span>
            <span className="p6-section-divider__line" aria-hidden />
          </div>
          <span className="p6-section-divider__label">CHOOSE YOUR EXPERIENCE</span>
          <div className="p6-home__divider-track p6-home__divider-track--right">
            <span className="p6-section-divider__line" aria-hidden />
            <span className="p6-heading p6-home__divider-ghost" aria-hidden>
              Self-Guided
            </span>
          </div>
        </div>

        <div className="p6-home__col-header p6-home__col-left">
          <span className="p6-heading">Self-Guided</span>
          <span className="p6-home__col-left-sub">
            Complete the 6-Step System in two phases
          </span>
        </div>

        <div className="p6-home__col-header p6-home__col-right">
          <span className="p6-heading">Guided</span>
          <span className="p6-home__col-right-sub">
            Perform6 guides you through all 6 Steps
          </span>
        </div>

        <div className="p6-home__phase-backdrop" aria-hidden />

        <GlowCard
          experience="phase"
          className="p6-home__phase1"
          onClick={handlePhase1Open}
          data-download-pending={!isSlotReady('phase1') || undefined}
          aria-label={isSlotReady('phase1') ? 'Phase 1' : 'Phase 1 — downloading'}
        >
          <PhaseCardContent
            title="Phase 1"
            keywords="Mobility · Stability · Power"
            steps="Steps 1-3"
            description={isGolfEdition
              ? 'Move better. Prepare for golf.'
              : 'Move better. Build your foundation.'}
            duration="15–20 minutes"
            approvedChevron
            titleIcon={isGolfEdition ? <PreGolfIcon className="p6-pre-golf-icon--home" /> : undefined}
          />
        </GlowCard>

        <GlowCard
          experience="phase"
          className="p6-home__phase2"
          onClick={handlePhase2Open}
          data-download-pending={!isSlotReady('phase2') || undefined}
          aria-label={isSlotReady('phase2') ? 'Phase 2' : 'Phase 2 — downloading'}
        >
          <PhaseCardContent
            title="Phase 2"
            keywords="Strength · Energy · Recovery"
            steps="Steps 4-6"
            description="Get stronger. Elevate your performance."
            duration="20–35 minutes"
            approvedChevron
          />
        </GlowCard>

        <div className="p6-home__full-backdrop" aria-hidden />

        <GlowCard
          experience="full-program"
          className="p6-home__full-program"
          onClick={handleFullProgramOpen}
          data-download-pending={!isSlotReady('full-program') || undefined}
          aria-label={isSlotReady('full-program') ? 'Full Program' : 'Full Program — downloading'}
        >
          <FullProgramContent
            title="Full Program"
            row1="Mobility · Stability · Power"
            row2="Strength · Energy · Recovery"
            steps="All 6 Steps"
            description={isGolfEdition
              ? 'The complete golf performance training system.'
              : 'The complete performance training system.'}
            duration="60 minutes"
          />
        </GlowCard>
      </div>

      <SessionModal
        open={startHereOpen}
        onClose={() => setStartHereOpen(false)}
        onBack={() => setStartHereOpen(false)}
        onPrimary={() => {
          setStartHereOpen(false);
          beginSession('start-here', touchVideos.startHere);
        }}
        title="Start Here"
        sessionDuration="5–10 minutes"
        sectionLabel={isGolfEdition ? 'GET READY FOR GOLF' : 'PREPARE FOR TRAINING'}
        items={START_HERE_ITEMS}
        showDuration={false}
        experience="start-here"
        icon={isGolfEdition ? <PreGolfIcon className="p6-pre-golf-icon--secondary" /> : undefined}
      />

      <SessionModal
        open={fullProgramOpen}
        onClose={() => setFullProgramOpen(false)}
        onBack={() => setFullProgramOpen(false)}
        onPrimary={() => {
          setFullProgramOpen(false);
          beginSession('full-program', touchVideos.fullProgram);
        }}
        title="Full Program"
        sessionDuration="60 minutes"
        sectionLabel="PERFORMANCE OUTCOMES"
        items={FULL_PROGRAM_ITEMS}
        showDuration={false}
        experience="full-program"
      />

      <SessionModal
        open={phase1Open}
        onClose={() => setPhase1Open(false)}
        onBack={() => setPhase1Open(false)}
        onPrimary={() => {
          setPhase1Open(false);
          beginSession('phase1', touchVideos.phase1);
        }}
        title="Phase 1"
        sessionDuration="15–20 minutes"
        sectionLabel={isGolfEdition ? 'PREPARE FOR GOLF' : 'BUILD YOUR FOUNDATION'}
        items={PHASE1_ITEMS}
        showDuration={false}
        experience="phase"
        className="p6-session-modal--phase1"
        icon={isGolfEdition ? <PreGolfIcon className="p6-pre-golf-icon--secondary" /> : undefined}
      />

      <SessionModal
        open={phase2Open}
        onClose={() => setPhase2Open(false)}
        onBack={() => setPhase2Open(false)}
        onPrimary={() => {
          setPhase2Open(false);
          beginSession('phase2', touchVideos.phase2);
        }}
        title="Phase 2"
        sessionDuration="20–35 minutes"
        sectionLabel="ELEVATE YOUR PERFORMANCE"
        items={PHASE2_ITEMS}
        showDuration={false}
        experience="phase"
        className="p6-session-modal--phase2"
      />

      <VideoPlayingModal
        open={sessionOpen}
        onClose={returnToMainMenu}
        accent="blue"
        experience={activeSession?.experience ?? 'phase'}
        variant={activeSession?.source === 'full-program' ? 'full-program' : 'simple'}
        sessionLabel={activeSession ? SESSION_LABEL[activeSession.source] : undefined}
        title={activeSession ? SESSION_LABEL[activeSession.source] : undefined}
        sessionDuration={
          activeSession?.source === 'full-program'
            ? '60 minutes'
            : activeSession?.source === 'phase1'
              ? '15–20 minutes'
              : activeSession?.source === 'phase2'
                ? '20–35 minutes'
                : '5–10 minutes'
        }
        sectionLabel={
          activeSession?.source === 'full-program'
            ? 'PERFORMANCE OUTCOMES'
            : activeSession?.source === 'phase1'
              ? isGolfEdition ? 'PREPARE FOR GOLF' : 'BUILD YOUR FOUNDATION'
              : activeSession?.source === 'phase2'
                ? 'ELEVATE YOUR PERFORMANCE'
                : isGolfEdition ? 'GET READY FOR GOLF' : 'PREPARE FOR TRAINING'
        }
        items={
          activeSession?.source === 'full-program'
            ? FULL_PROGRAM_ITEMS
            : activeSession?.source === 'phase1'
              ? PHASE1_ITEMS
              : activeSession?.source === 'phase2'
                ? PHASE2_ITEMS
                : START_HERE_ITEMS
        }
        startedAt={activeSession?.startedAt}
        totalSeconds={activeSession?.source === 'full-program' ? 3600 : 45 * 60}
        icon={
          isGolfEdition &&
          (activeSession?.source === 'start-here' || activeSession?.source === 'phase1')
            ? <PreGolfIcon className="p6-pre-golf-icon--secondary" />
            : undefined
        }
        className={
          activeSession?.source === 'phase1'
            ? 'p6-session-modal--phase1'
            : activeSession?.source === 'phase2'
              ? 'p6-session-modal--phase2'
              : undefined
        }
      />

      {showDownloadOverlay && !pendingDownloadSource && connectionStatus !== 'offline' ? (
        <DownloadProgressOverlay
          ui={downloadUi}
          programsReadyCount={programsReadyCount}
          programsTotalCount={programsTotalCount}
        />
      ) : null}

      {pendingDownloadSource ? (
        <DownloadProgressOverlay
          ui={downloadUi}
          programsReadyCount={programsReadyCount}
          programsTotalCount={programsTotalCount}
          programLabel={SESSION_LABEL[pendingDownloadSource]}
          unavailableReason={
            !getTouchSlotMedia(playbackState.manifest, pendingDownloadSource).mediaVersionId
              ? 'unassigned'
              : connectionStatus === 'offline' ? 'offline' : undefined
          }
          onReturnToMenu={() => setPendingDownloadSource(null)}
        />
      ) : null}

      {previewDownloadSource ? (
        <DownloadProgressOverlay
          ui={DOWNLOAD_CARD_PREVIEW_UI}
          programsReadyCount={3}
          programsTotalCount={4}
          programLabel={SESSION_LABEL[previewDownloadSource]}
          onReturnToMenu={() => undefined}
        />
      ) : null}
    </main>
  );

  if (runtimeConfig.isSimulator) {
    return <BluefinMasterFrame>{home}</BluefinMasterFrame>;
  }

  return home;
}
