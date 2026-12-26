import { getNodeFs, toNodeSdPath } from '../platform/brightSignNode';

export const HD_KEY_LOG_SD_PATH = 'SD:/perform6-hd-key.log';
export const HD_KEY_LOG_MAX_CHARS = 60_000;
export const HD_KEY_LOG_KEEP_CHARS = 30_000;

export type HdKeyLogState =
  | 'READY'
  | 'TIMEOUT'
  | 'KEY_MISSING'
  | 'KEY_INVALID'
  | 'REGISTRY_UNAVAILABLE'
  | 'RETRY_EXHAUSTED'
  | 'FILE_UNAVAILABLE'
  | 'VIDEO_ERROR'
  | 'RESTORING';

export interface HdKeyLogFields {
  state: HdKeyLogState | string;
  asset?: string | null;
  attempt?: number;
  maxAttempts?: number;
  reason?: string;
  source?: string;
}

export interface HdKeyLogUploadEntry {
  level: 'INFO' | 'WARN' | 'ERROR';
  source: 'JS';
  message: string;
  loggedAt: string;
  line: string;
}

const SECRET_PATTERN = /keyHex|ivHex|EncryptionKey/i;

export function capHdKeyLogText(text: string): string {
  if (text.length <= HD_KEY_LOG_MAX_CHARS) return text;
  return text.slice(-HD_KEY_LOG_KEEP_CHARS);
}

function safeToken(value: string | null | undefined, fallback = ''): string {
  const trimmed = (value ?? '').trim();
  if (!trimmed || SECRET_PATTERN.test(trimmed)) return fallback;
  return trimmed.replace(/[|\r\n]/g, '_').slice(0, 80);
}

export function formatHdKeyLogLine(
  fields: HdKeyLogFields,
  loggedAt = new Date().toISOString(),
): string {
  const parts = [
    loggedAt,
    'HD226',
    'MEDIA',
    'HD_KEY',
    `state=${safeToken(fields.state, 'UNKNOWN')}`,
  ];
  const asset = safeToken(fields.asset);
  if (asset) parts.push(`asset=${asset}`);
  if (fields.attempt != null && fields.maxAttempts != null) {
    parts.push(`attempt=${fields.attempt}/${fields.maxAttempts}`);
  } else if (fields.attempt != null) {
    parts.push(`attempts=${fields.attempt}`);
  }
  const reason = safeToken(fields.reason);
  if (reason) parts.push(`reason=${reason}`);
  const source = safeToken(fields.source);
  if (source) parts.push(`source=${source}`);
  parts.push('secretLogged=0');
  return parts.join('|');
}

export function parseHdKeyLogLine(line: string): HdKeyLogUploadEntry | null {
  const trimmed = line.trim();
  if (!trimmed || SECRET_PATTERN.test(trimmed)) return null;
  const splitAt = trimmed.indexOf('|');
  if (splitAt <= 0) return null;
  const loggedAt = trimmed.slice(0, splitAt);
  if (Number.isNaN(Date.parse(loggedAt))) return null;
  const message = `[Perform6] ${trimmed.slice(splitAt + 1)}`.slice(0, 8000);
  const failed =
    /state=(TIMEOUT|KEY_MISSING|KEY_INVALID|REGISTRY_UNAVAILABLE|RETRY_EXHAUSTED|FILE_UNAVAILABLE|VIDEO_ERROR)/.test(
      trimmed,
    );
  return {
    level: failed ? 'WARN' : 'INFO',
    source: 'JS',
    message,
    loggedAt,
    line: trimmed,
  };
}

function logNodePath(): string {
  return toNodeSdPath(HD_KEY_LOG_SD_PATH);
}

function readLogText(): string {
  const fs = getNodeFs();
  if (!fs) return '';
  const nodePath = logNodePath();
  try {
    if (!fs.existsSync(nodePath)) return '';
    const raw = fs.readFileSync(nodePath, 'utf8');
    return typeof raw === 'string' ? raw : String(raw);
  } catch {
    return '';
  }
}

function writeLogText(text: string): void {
  const fs = getNodeFs();
  if (!fs) return;
  try {
    fs.writeFileSync(logNodePath(), capHdKeyLogText(text), 'utf8');
  } catch {
    // SD write failure must never interrupt playback.
  }
}

export function appendHdKeyLog(fields: HdKeyLogFields): string {
  const line = formatHdKeyLogLine(fields);
  const existing = readLogText();
  const next = `${existing}${existing && !existing.endsWith('\n') ? '\n' : ''}${line}\n`;
  writeLogText(next);
  return line;
}

export function readHdKeyLogUploadEntries(): HdKeyLogUploadEntry[] {
  return readLogText()
    .split('\n')
    .map((line) => parseHdKeyLogLine(line))
    .filter((entry): entry is HdKeyLogUploadEntry => entry != null);
}

export function trimHdKeyLogUploaded(uploadedLines: string[]): void {
  if (uploadedLines.length === 0) return;
  const remaining = new Set(uploadedLines);
  const kept = readLogText()
    .split('\n')
    .filter((line) => {
      const trimmed = line.trim();
      if (!trimmed) return false;
      if (remaining.has(trimmed)) {
        remaining.delete(trimmed);
        return false;
      }
      return true;
    });
  writeLogText(kept.length > 0 ? `${kept.join('\n')}\n` : '');
}
