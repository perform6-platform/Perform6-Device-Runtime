import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

const sdCacheBridge = fs.readFileSync('src/services/sdCacheBridge.ts', 'utf8');
const media = fs.readFileSync('src/services/media.ts', 'utf8');
const mediaAssetPool = fs.readFileSync('src/services/mediaAssetPool.ts', 'utf8');
const mediaRealize = fs.readFileSync('src/services/mediaRealize.ts', 'utf8');
const syncEngine = fs.readFileSync('src/services/syncEngine.ts', 'utf8');
const runtime = fs.readFileSync('src/contexts/RuntimeContext.tsx', 'utf8');

test('CACHED requires a realized playable file, not an AssetPool object', () => {
  assert.match(sdCacheBridge, /export function isPlayableMedia\(/);
  assert.match(
    sdCacheBridge,
    /An AssetPool object is staging data and never qualifies/,
  );
  assert.match(
    sdCacheBridge,
    /export function isMediaConfirmedOnSd\(mediaVersionId: string\): boolean \{\s*return isPlayableMedia\(mediaVersionId\);/,
  );
  assert.match(syncEngine, /claimedIds\.filter\(\(id\) => isPlayableMedia\(id\)\)/);
  assert.doesNotMatch(
    syncEngine,
    /cachedMediaVersionIds: claimedIds/,
  );
});

test('pool success stays realizing until the realized file is verified', () => {
  assert.match(mediaAssetPool, /status: 'realizing'/);
  assert.match(media, /progress\.status === 'done'/);
  assert.match(media, /status: 'realizing'/);
  assert.match(mediaRealize, /function mediaFileExists\(/);
  assert.match(mediaRealize, /if \(!\(size > 0\)\) return false/);
  assert.match(syncEngine, /phase: 'REALIZING'/);
  assert.match(
    syncEngine,
    /if \(!isPlayableMedia\(progress\.mediaVersionId, progress\.totalBytes\)\)/,
  );
});

test('realize failure removes ids from both succeeded and downloaded', () => {
  assert.match(
    media,
    /result\.succeeded = result\.succeeded\.filter\(\(id\) => realizedIds\.has\(id\)\)/,
  );
  assert.match(
    media,
    /result\.downloaded = result\.downloaded\.filter\(\(id\) => realizedIds\.has\(id\)\)/,
  );
  assert.match(media, /AssetRealizer did not produce playable media/);
  assert.match(
    syncEngine,
    /const cachedCount = mediaItems\.filter\(\(item\) =>\s*isPlayableMedia\(item\.mediaVersionId, item\.fileSize\)/,
  );
  assert.match(syncEngine, /success: jobOk/);
  assert.match(syncEngine, /playable media files/);
});

test('overlapping media sync is single-flight and busy errors stay transient', () => {
  assert.match(mediaAssetPool, /download already in progress/);
  assert.match(mediaAssetPool, /busy: true/);
  assert.match(sdCacheBridge, /export function isTransientMediaBusyError\(/);
  assert.match(runtime, /pendingMediaSyncRef/);
  assert.match(runtime, /Sync queued — media download already in progress/);
  assert.match(syncEngine, /isTransientMediaBusyError\(progress\.errorMessage\)/);
  assert.match(runtime, /result\.success \|\| result\.manifest/);
});
