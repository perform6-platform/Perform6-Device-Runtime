/**
 * LED SD playback file. On XT2145 this is the durable command transport;
 * PostBSMessage is only a low-latency hint. XC retains the same FALLBACK.
 */
import { getNodeFs, toNodeSdPath } from './brightSignNode';
import { toLedPlayableSrc } from '../services/playbackSrc';

const LED_FILE_SD = 'SD:/perform6-led-playback.json';
const XT_FILE_SD = 'SD:/perform6-xt-playback.json';
const STATUS_SD = 'SD:/perform6-led-playback-status.json';
const STATUS_XT_SD = 'SD:/perform6-xt-playback-status.json';
const BUS_SD = 'SD:/perform6-led-bus.json';
const BUS_XT_SD = 'SD:/perform6-xt-bus.json';
const VOLUME_FLUSH_DELAY_MS = 400;

export type LedPlaybackTarget = 'led' | 'led2' | 'led3';

export interface LedPlaybackCommand {
  target: LedPlaybackTarget;
  src: string;
  fallbackSrc: string;
  mediaVersionId: string;
  encryptionAssetId?: string;
  mediaTitle: string;
  screenKey: string;
  loop: string;
  paused: string;
  muted: string;
  volumePercent: string;
  restartNonce: string;
  idle?: boolean;
  writtenAt: string;
}

export interface LedPlaybackFile {
  type: 'led-playback';
  writtenAt: string;
  commands: LedPlaybackCommand[];
}

export interface LedPlaybackStatus {
  type?: string;
  ok?: string;
  ended?: string;
  detail?: string;
  state?: string;
  src?: string;
  role?: string;
  wantUrl?: string;
  restartNonce?: string;
  /** BrightScript's JSON writer lowercases associative-array keys. */
  wanturl?: string;
  restartnonce?: string;
  /** Per-role map written by autorun (in-memory merge + atomic sidecars). */
  roles?: Partial<Record<LedPlaybackTarget, LedPlaybackStatus>>;
}

export interface LedBusHeartbeat {
  type?: string;
  detail?: string;
  src?: string;
  ts?: string;
}

let lastSig = '';
let pendingFile: LedPlaybackFile | null = null;
let flushTimer: number | null = null;

function signatureOf(file: LedPlaybackFile): string {
  return file.commands
    .map((c) =>
      [
        c.target,
        c.src,
        c.idle,
        c.mediaVersionId,
        c.encryptionAssetId,
        c.restartNonce,
        c.volumePercent,
        c.loop,
        c.paused,
        c.muted,
        c.writtenAt,
      ].join('|'),
    )
    .join('||');
}

type NodeFsWithRename = {
  renameSync?: (from: string, to: string) => void;
};

function writeAtomic(sdPath: string, body: string): boolean {
  const fs = getNodeFs();
  if (!fs) return false;
  try {
    const finalPath = toNodeSdPath(sdPath);
    const tmpPath = `${finalPath}.tmp`;
    fs.writeFileSync(tmpPath, body, 'utf8');
    try {
      const fsAny = fs as NodeFsWithRename;
      if (typeof fsAny.renameSync === 'function') {
        fsAny.renameSync(tmpPath, finalPath);
      } else {
        fs.writeFileSync(finalPath, body, 'utf8');
        try {
          fs.unlinkSync(tmpPath);
        } catch {
          /* ignore */
        }
      }
    } catch {
      fs.writeFileSync(finalPath, body, 'utf8');
    }
    return true;
  } catch (error) {
    console.warn('[Perform6] LED playback file write failed', sdPath, error);
    return false;
  }
}

function unlinkSdBestEffort(sdPath: string): boolean {
  const fs = getNodeFs();
  if (!fs) return false;
  try {
    const path = toNodeSdPath(sdPath);
    if (!fs.existsSync(path)) return true;
    fs.unlinkSync(path);
    return true;
  } catch (error) {
    console.warn('[Perform6] LED playback file unlink failed', sdPath, error);
    return false;
  }
}

/**
 * Remove durable LED play commands so autorun cannot re-PlayFile deleted media
 * after Clear SD Cache. Does not touch OTA or media pools.
 */
export function clearLedPlaybackCommandFiles(): void {
  if (flushTimer != null) {
    window.clearTimeout(flushTimer);
    flushTimer = null;
  }
  pendingFile = null;
  lastSig = '';
  const okLed = unlinkSdBestEffort(LED_FILE_SD);
  const okXt = unlinkSdBestEffort(XT_FILE_SD);
  console.info('[Perform6] LED playback command files cleared', {
    led: okLed,
    xt: okXt,
  });
}

function writeFileSync(file: LedPlaybackFile): boolean {
  const body = JSON.stringify(file);
  const ledOk = writeAtomic(LED_FILE_SD, body);
  // Legacy XT single-command shape for older autorun / diagnostics.
  const ledCmd = file.commands.find((c) => c.target === 'led');
  if (ledCmd) {
    const legacy = {
      type: 'xt-playback',
      role: 'touch',
      src: ledCmd.src,
      idle: ledCmd.idle,
      fallbackSrc: ledCmd.fallbackSrc,
      mediaVersionId: ledCmd.mediaVersionId,
      encryptionAssetId: ledCmd.encryptionAssetId,
      mediaTitle: ledCmd.mediaTitle,
      screenKey: ledCmd.screenKey,
      loop: ledCmd.loop,
      paused: ledCmd.paused,
      muted: ledCmd.muted,
      volumePercent: ledCmd.volumePercent,
      restartNonce: ledCmd.restartNonce,
      writtenAt: ledCmd.writtenAt,
    };
    writeAtomic(XT_FILE_SD, JSON.stringify(legacy));
  }
  if (ledOk) {
    lastSig = signatureOf(file);
    console.info('[Perform6] led-playback file written (SD bus — bridge optional)', {
      targets: file.commands.map((c) => c.target),
      srcs: file.commands.map((c) => c.src),
    });
  }
  return ledOk;
}

function flushPending(): void {
  flushTimer = null;
  const file = pendingFile;
  pendingFile = null;
  if (!file) return;
  if (signatureOf(file) === lastSig) return;
  writeFileSync(file);
}

export function toLedPlaybackCommand(
  partial: Omit<LedPlaybackCommand, 'writtenAt'> & { writtenAt?: string },
): LedPlaybackCommand | null {
  if (!partial.target) return null;
  const src = toLedPlayableSrc(partial.src);
  const fallbackSrc = toLedPlayableSrc(partial.fallbackSrc);
  const playSrc = src || fallbackSrc;
  if (!playSrc && !partial.idle) {
    console.warn('[Perform6] LED command dropped — no local playable src', {
      target: partial.target,
      src: partial.src,
      fallbackSrc: partial.fallbackSrc,
    });
    return null;
  }
  return {
    target: partial.target,
    src: playSrc,
    idle: partial.idle || undefined,
    fallbackSrc: fallbackSrc || '',
    mediaVersionId: partial.mediaVersionId ?? '',
    encryptionAssetId: partial.encryptionAssetId ?? '',
    mediaTitle: partial.mediaTitle ?? '',
    screenKey: partial.screenKey ?? 'SCREEN_1',
    loop: partial.loop ?? 'true',
    paused: partial.paused ?? 'false',
    muted: partial.muted ?? 'false',
    volumePercent: partial.volumePercent ?? '100',
    restartNonce: partial.restartNonce ?? '0',
    writtenAt: partial.writtenAt ?? String(Date.now()),
  };
}

/**
 * Persist one or more LED commands. Play/src/nonce = immediate write.
 */
export function writeLedPlaybackFile(
  commands: Array<Omit<LedPlaybackCommand, 'writtenAt'> & { writtenAt?: string }>,
  options?: { immediate?: boolean; force?: boolean },
): boolean {
  const now = String(Date.now());
  const cmds: LedPlaybackCommand[] = [];
  for (const partial of commands) {
    const cmd = toLedPlaybackCommand({
      ...partial,
      writtenAt: options?.force ? now : (partial.writtenAt ?? now),
    });
    if (cmd) cmds.push(cmd);
  }
  if (cmds.length === 0) return false;

  const file: LedPlaybackFile = {
    type: 'led-playback',
    writtenAt: now,
    commands: cmds,
  };

  const immediate = options?.immediate !== false;
  if (immediate) {
    if (flushTimer != null) {
      window.clearTimeout(flushTimer);
      flushTimer = null;
    }
    pendingFile = null;
    return writeFileSync(file);
  }

  pendingFile = file;
  if (flushTimer != null) return true;
  flushTimer = window.setTimeout(flushPending, VOLUME_FLUSH_DELAY_MS);
  return true;
}

function readJsonFile(sdPath: string): Record<string, unknown> | null {
  const fs = getNodeFs();
  if (!fs) return null;
  try {
    const path = toNodeSdPath(sdPath);
    if (!fs.existsSync(path)) return null;
    const raw = fs.readFileSync(path, 'utf8');
    const text = typeof raw === 'string' ? raw : String(raw);
    if (!text.trim()) return null;
    return JSON.parse(text) as Record<string, unknown>;
  } catch {
    return null;
  }
}

function asStatus(raw: Record<string, unknown> | null): LedPlaybackStatus | null {
  if (!raw) return null;
  const status = raw as LedPlaybackStatus;
  return {
    ...status,
    wantUrl: status.wantUrl ?? status.wanturl,
    restartNonce: status.restartNonce ?? status.restartnonce,
  };
}

function statusRolePath(role: LedPlaybackTarget): string {
  return `SD:/perform6-led-playback-status-${role}.json`;
}

/**
 * Full status document (may include roles map). Prefer readLedPlaybackStatusForRole.
 */
export function readLedPlaybackStatus(): LedPlaybackStatus | null {
  return (
    asStatus(readJsonFile(STATUS_SD)) ?? asStatus(readJsonFile(STATUS_XT_SD))
  );
}

/**
 * Status for one LED role — sidecar first (atomic per-role), then roles map, then flat.
 */
export function readLedPlaybackStatusForRole(
  role: LedPlaybackTarget,
): LedPlaybackStatus | null {
  const sidecar = asStatus(readJsonFile(statusRolePath(role)));
  if (sidecar) {
    return { ...sidecar, role: sidecar.role ?? role };
  }

  const doc = readLedPlaybackStatus();
  const fromRoles = doc?.roles?.[role];
  if (fromRoles && typeof fromRoles === 'object') {
    const normalized = asStatus(fromRoles as unknown as Record<string, unknown>);
    return normalized
      ? { ...normalized, type: doc?.type ?? normalized.type, role }
      : null;
  }

  if (doc?.role === role) return doc;
  return null;
}

export function readLedBusHeartbeat(): LedBusHeartbeat | null {
  return (
    (readJsonFile(BUS_SD) as LedBusHeartbeat | null) ??
    (readJsonFile(BUS_XT_SD) as LedBusHeartbeat | null)
  );
}

export function isLedStatusStarted(status: LedPlaybackStatus | null | undefined): boolean {
  if (!status) return false;
  if (status.ok !== '1') return false;
  const state = status.state ?? '';
  if (state === 'started' || state === 'started-transport' || state === '') return true;
  const detail = status.detail ?? '';
  return detail.startsWith('file-play-') && !detail.includes('pending');
}

/** @deprecated Prefer writeLedPlaybackFile / readLed* — kept for XT bridge imports. */
export type XtPlaybackRecord = LedPlaybackCommand & {
  type: 'xt-playback';
  role: 'touch';
};
export type XtPlaybackStatus = LedPlaybackStatus;
export type XtBusHeartbeat = LedBusHeartbeat;

export function writeXtPlaybackFile(
  record: Omit<LedPlaybackCommand, 'writtenAt' | 'target'> & {
    type?: string;
    role?: string;
    target?: LedPlaybackTarget;
    writtenAt?: string;
  },
  options?: { immediate?: boolean; force?: boolean },
): boolean {
  return writeLedPlaybackFile(
    [
      {
        target: 'led',
        src: record.src,
        idle: record.idle,
        fallbackSrc: record.fallbackSrc ?? '',
        mediaVersionId: record.mediaVersionId ?? '',
        encryptionAssetId: record.encryptionAssetId ?? '',
        mediaTitle: record.mediaTitle ?? '',
        screenKey: record.screenKey ?? 'SCREEN_1',
        loop: record.loop ?? 'true',
        paused: record.paused ?? 'false',
        muted: record.muted ?? 'false',
        volumePercent: record.volumePercent ?? '100',
        restartNonce: record.restartNonce ?? '0',
      },
    ],
    options,
  );
}

export function readXtPlaybackStatus(): LedPlaybackStatus | null {
  return readLedPlaybackStatusForRole('led');
}

export function readXtBusHeartbeat(): LedBusHeartbeat | null {
  return readLedBusHeartbeat();
}
