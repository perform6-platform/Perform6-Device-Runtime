import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';

const source = fs.readFileSync('src/services/syncEngine.ts', 'utf8');

test('sync success is blocked by incomplete cache or failed completion reports', () => {
  assert.match(source, /const hasIncompleteDownloads =/);
  assert.match(source, /expectedDownloads > 0 && cachedCount < expectedDownloads/);
  assert.match(source, /const hasUnreportedCompletions = completeReportFailures > 0/);
  assert.match(source, /const jobOk = !hasIncompleteDownloads && !hasUnreportedCompletions/);
  assert.match(source, /status: jobOk \? 'SUCCESS' : 'FAILED'/);
  assert.match(source, /const success = jobOk && reportedStatus\.status === 'SUCCESS'/);
  assert.match(source, /verifiedMediaSync: success && expectedDownloads > 0/);
});

test('the status message exposes completion-report failures for retry diagnostics', () => {
  assert.match(source, /completion report\(s\) failed/);
});

test('a resumed response must pass the same pool and local file verification', () => {
  const pool = fs.readFileSync('src/services/mediaAssetPool.ts', 'utf8');
  assert.match(pool, /const ok = code === 200 \|\| code === 206/);
  assert.match(pool, /await confirmCachedFile\(item, finishedAsset\.name\)[^]*?if \(!verified\)[^]*?return;[^]*?onPoolReady\?\.\(item\)/);
  assert.match(pool, /runFetcher\.start\(needFetch, \{ progressInterval: PORTAL_PROGRESS_MS \/ 1_000 \}\)/);
  assert.match(pool, /detail\.fileName \?\? detail\.filename/);
});

test('a reused file and an individual download are playable before the batch ends', async () => {
  const items = ['reused', 'day-12', 'missed-event', 'bad-file'].map((id) => ({
    mediaVersionId: id, fileUrl: `https://example.invalid/${id}.mp4`, fileSize: '4096',
  }));
  const playable = new Set();
  const reports = [];
  const flags = new Map(items.map((item) => [item.mediaVersionId, Promise.withResolvers()]));
  const releaseBatch = Promise.withResolvers();
  const hooks = Promise.withResolvers();
  let realizationActive = false;
  const dependencies = {
    './sdCacheBridge': {
      hasSdCachedMedia: () => false,
      isPlayableMedia: (id) => playable.has(id),
    },
    './mediaAssetPool': {
      isMediaAssetPoolAvailable: () => true,
      downloadMediaItemsViaAssetPool: async (_items, onProgress, { onPoolReady }) => {
        onPoolReady(items[0]);
        hooks.resolve({ onPoolReady, onProgress });
        await releaseBatch.promise;
        return { succeeded: items.map((item) => item.mediaVersionId), downloaded: [], failed: [], failureReasons: {} };
      },
    },
    './mediaRealize': {
      realizeMediaAssetsViaRealizer: async ([item]) => {
        assert.equal(realizationActive, false);
        realizationActive = true;
        await Promise.resolve();
        realizationActive = false;
        const id = item.mediaVersionId;
        if (id !== 'bad-file') playable.add(id);
        return { succeeded: [id], failed: [], failureReasons: {} };
      },
    },
    './manifest': { resolveMediaFileUrl: (url) => url },
    './offlineCache': { offlineCacheService: { storeMediaMeta: async () => {} } },
    './sdStorageInfo': { refreshSdStorageInfo: async () => null },
    './downloadProgress': { resetDownloadUiState() {}, setDownloadUiState() {} },
  };
  const { outputText } = ts.transpileModule(fs.readFileSync('src/services/media.ts', 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const exports = {};
  vm.runInNewContext(outputText, { exports, console: { warn() {} }, require: (name) => dependencies[name] ?? {} });
  const pending = exports.downloadMediaBatchToSd(items, (event) => {
    if (event.status !== 'done') return;
    reports.push(event.mediaVersionId);
    flags.get(event.mediaVersionId).resolve();
  });
  const { onPoolReady, onProgress } = await hooks.promise;
  await flags.get('reused').promise;
  await onProgress({ status: 'done', mediaVersionId: 'bad-file' });
  assert.deepEqual(reports, ['reused']);
  onPoolReady(items[1]);
  onPoolReady(items[1]);
  await flags.get('day-12').promise;
  assert.deepEqual(reports, ['reused', 'day-12']);
  releaseBatch.resolve();
  const result = await pending;
  assert.deepEqual(reports, ['reused', 'day-12', 'missed-event']);
  assert.deepEqual([...result.failed], ['bad-file']);
});
