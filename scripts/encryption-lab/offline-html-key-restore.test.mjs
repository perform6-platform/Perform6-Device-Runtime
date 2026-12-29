import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';

const read = (file) => fs.readFileSync(file, 'utf8');
const code = ts.transpileModule(read('src/services/mediaEncryption.ts'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS },
}).outputText;
const metaKey = 'perform6-encrypted-media-v1';
const fixtureKey = '0123456789abcdeffedcba9876543210';
const fixtureIv = '12'.repeat(16);
const record = (overrides = {}) => JSON.stringify({
  version: 1, algorithm: 'AesCtr', keyHex: fixtureKey, ivHex: fixtureIv, ...overrides,
});

function boot({ storage = new Map(), readEntry, online = false, autorunRead } = {}) {
  const reads = [];
  const posts = [];
  const logs = [];
  let moduleLoads = 0;
  const listeners = [];
  const context = {
    exports: {},
    require(id) {
      if (id === './hdKeyLog') return { appendHdKeyLog: (entry) => logs.push(entry) };
      if (id === '../platform/bsMessagePort') {
        return {
          getSharedMessagePort() {
            assert.ok(online || autorunRead, 'message port must be explicitly enabled by the test');
            return {
              PostBSMessage(message) {
                posts.push(message.type);
                if (message.type !== 'p6-media-key-request' || !autorunRead) return;
                const response = autorunRead(message);
                queueMicrotask(() => {
                  for (const listener of listeners) listener({ data: response });
                });
              },
            };
          },
          subscribeBsMessages(listener) {
            listeners.push(listener);
            return () => {
              const index = listeners.indexOf(listener);
              if (index >= 0) listeners.splice(index, 1);
            };
          },
        };
      }
      assert.equal(id, '@brightsign/registry');
      moduleLoads++;
      if (!readEntry) throw new Error('module unavailable');
      return class {
        read(section, key) {
          reads.push([section, key]);
          return readEntry(section, key);
        }
      };
    },
    localStorage: {
      getItem: (key) => storage.get(key) ?? null,
      setItem: (key, value) => storage.set(key, value),
    },
    window: { dispatchEvent() {}, setTimeout, clearTimeout },
    CustomEvent: class {},
    console: { info: (...args) => logs.push(args), warn: (...args) => logs.push(args) },
    setTimeout,
    clearTimeout,
  };
  vm.runInNewContext(code, context);
  return { api: context.exports, reads, posts, logs, moduleLoads: () => moduleLoads };
}

function stage(api, mediaVersionId, keyHex = fixtureKey) {
  const encryption = { algorithm: 'AesCtr', keyHex, ivHex: fixtureIv };
  api.stageEncryptedMediaKeys([{ mediaVersionId, encryption }]);
  assert.equal(encryption.keyHex, '');
  assert.equal(encryption.ivHex, '');
}

test('cold boot accepts legacy registry and native message field casing', async () => {
  const storage = new Map();
  const initial = boot({ storage, online: true });
  stage(initial.api, 'day-27');
  initial.api.markEncryptedMediaCached('day-27');

  const direct = boot({ storage, readEntry: async () => JSON.stringify({
    version: 1, algorithm: 'AesCtr', keyhex: fixtureKey, ivhex: fixtureIv,
  }) });
  assert.equal(await direct.api.restoreHtmlPlaybackKey('day-27'), 'ready');

  const reply = { type: 'p6-media-key-response', state: 'ready',
    requestid: '', assetid: 'day-27', keyhex: fixtureKey, ivhex: fixtureIv };
  const native = boot({ storage, autorunRead: (request) => {
    reply.requestid = request.requestId;
    return reply;
  } });
  assert.equal(await native.api.restoreHtmlPlaybackKeyViaAutorun('day-27'), 'ready');
  assert.equal(native.api.htmlPlaybackEncryption('day-27')?.keyAndIvHex, fixtureKey + fixtureIv);
  assert.equal(reply.keyhex, '');
  assert.equal(reply.ivhex, '');
  assert.deepEqual(native.logs.map((entry) => entry.state), ['NATIVE_REQUEST', 'NATIVE_RECEIVED']);
  assert.equal(native.logs[0].reason, native.logs[1].reason);
  assert.ok(!JSON.stringify(native.logs).includes(fixtureKey));
  const autorun = read('brightsign/autorun.brs');
  assert.match(autorun, /msg\.AddReplace\("requestId", requestId\)/);
  assert.match(autorun, /record\.AddReplace\("keyHex", keyHex\)/);
});

test('online RAM hit preserves existing key staging and never loads the registry module', async () => {
  const { api, reads, posts, moduleLoads } = boot({ online: true });
  stage(api, 'day-27');
  api.markEncryptedMediaCached('day-27');
  assert.equal(await api.restoreHtmlPlaybackKey('day-27'), 'ready');
  assert.equal(api.htmlPlaybackEncryption('day-27')?.keyAndIvHex, fixtureKey + fixtureIv);
  assert.deepEqual(posts, ['p6-media-key-store']);
  assert.deepEqual(reads, []);
  assert.equal(moduleLoads(), 0);
});

test('cold boot reads existing registry entry without network, bridge, or writes; next clip uses its own key', async () => {
  const nextIv = '34'.repeat(16);
  const storage = new Map();
  const before = boot({ storage, online: true });
  for (const id of ['DAY-27', 'day-28']) {
    stage(before.api, id);
    before.api.markEncryptedMediaCached(id);
  }
  const metadata = storage.get(metaKey);
  const { api, reads, logs } = boot({
    storage,
    readEntry: async (_section, key) => key === 'asset_day-27' ? record() : record({ ivHex: nextIv }),
  });
  assert.equal(api.htmlPlaybackEncryption('DAY-27'), null);
  const first = api.restoreHtmlPlaybackKey('DAY-27');
  assert.equal(api.restoreHtmlPlaybackKey('DAY-27'), first, 'coalesce concurrent misses');
  assert.equal(await first, 'ready');
  assert.equal(api.htmlPlaybackEncryption('DAY-27')?.keyAndIvHex, fixtureKey + fixtureIv);
  assert.equal(api.htmlPlaybackEncryption('day-28'), null);
  assert.equal(await api.restoreHtmlPlaybackKey('day-28'), 'ready');
  assert.equal(api.htmlPlaybackEncryption('day-28')?.keyAndIvHex, fixtureKey + nextIv);
  assert.deepEqual(reads, [
    ['perform6_media_keys', 'asset_day-27'],
    ['perform6_media_keys', 'asset_day-28'],
  ]);
  assert.equal(storage.get(metaKey), metadata);
  assert.doesNotMatch(metadata, /keyHex|ivHex/);
  assert.deepEqual(logs, []);
});

test('does not open the registry for plaintext or an invalid ID', async () => {
  const { api, moduleLoads } = boot();
  for (const id of ['plaintext', '../invalid']) {
    assert.equal(await api.restoreHtmlPlaybackKey(id), 'not-encrypted');
  }
  assert.equal(moduleLoads(), 0);
});

for (const [label, expected, readEntry] of [
  ['missing entry', 'key-missing', async () => ''],
  ['malformed record', 'key-invalid', async () => '{'],
  ['unsupported version', 'key-invalid', async () => record({ version: 2 })],
  ['invalid key size', 'key-invalid', async () => record({ keyHex: 'abc' })],
  ['invalid IV', 'key-invalid', async () => record({ ivHex: 'z'.repeat(32) })],
  ['incompatible repeated key', 'key-invalid', async () => record({ keyHex: '12'.repeat(16) })],
  ['unavailable module', 'registry-unavailable', undefined],
  ['read error', 'registry-unavailable', async () => { throw new Error('sensitive input'); }],
  ['missing key throw', 'key-missing', async () => { throw new Error('not found'); }],
]) {
  test(`offline restore fails closed on ${label}`, async () => {
    const { api, logs } = boot({ readEntry });
    api.markEncryptedMediaCached('asset');
    assert.equal(await api.restoreHtmlPlaybackKey('asset'), expected);
    assert.equal(api.htmlPlaybackEncryption('asset'), null);
    assert.deepEqual(logs, []);
  });
}

test('online sync wins over an in-flight registry read', async () => {
  let resolve;
  const { api, reads } = boot({ online: true, readEntry: () => new Promise((done) => { resolve = done; }) });
  api.markEncryptedMediaCached('asset');
  const restore = api.restoreHtmlPlaybackKey('asset');
  await Promise.resolve();
  assert.equal(reads.length, 1);
  const freshKey = '01'.repeat(8) + '23'.repeat(8);
  stage(api, 'asset', freshKey);
  resolve(record());
  assert.equal(await restore, 'ready');
  assert.equal(api.htmlPlaybackEncryption('asset')?.keyAndIvHex, freshKey + fixtureIv);
});

test('a late read cannot repopulate an evicted asset, even if its ID is reused', async () => {
  let resolve;
  const { api } = boot({ readEntry: () => new Promise((done) => { resolve = done; }) });
  api.markEncryptedMediaCached('asset');
  const restore = api.restoreHtmlPlaybackKey('asset');
  await Promise.resolve();
  api.clearEncryptedMediaCached(['asset']);
  api.markEncryptedMediaCached('asset');
  resolve(record());
  assert.equal(await restore, 'not-encrypted');
  assert.equal(api.htmlPlaybackEncryption('asset'), null);
});

test('HD226 fallback retrieves only the selected key through the existing local message port', async () => {
  const { api, posts } = boot({
    autorunRead: (message) => ({
      type: 'p6-media-key-response',
      requestId: message.requestId,
      assetId: message.assetId,
      state: 'ready',
      algorithm: 'AesCtr',
      keyHex: fixtureKey,
      ivHex: fixtureIv,
    }),
  });
  api.markEncryptedMediaCached('day-27');
  assert.equal(await api.restoreHtmlPlaybackKeyViaAutorun('day-27'), 'ready');
  assert.equal(api.htmlPlaybackEncryption('day-27')?.keyAndIvHex, fixtureKey + fixtureIv);
  assert.deepEqual(posts, ['p6-media-key-request']);
});

test('HD226 fallback rejects a mismatched asset response and remains fail-closed', async () => {
  const { api } = boot({
    autorunRead: (message) => ({
      type: 'p6-media-key-response',
      requestId: message.requestId,
      assetId: 'different-asset',
      state: 'ready',
      keyHex: fixtureKey,
      ivHex: fixtureIv,
    }),
  });
  api.markEncryptedMediaCached('day-27');
  assert.equal(await api.restoreHtmlPlaybackKeyViaAutorun('day-27'), 'key-invalid');
  assert.equal(api.htmlPlaybackEncryption('day-27'), null);
});

test('both HTML surfaces wait for a key before assigning src and Bluefin still pauses in a session', () => {
  const hook = read('src/hooks/useHtmlPlaybackEncryption.ts');
  assert.match(hook, /if \(!needsKey \|\| !src \|\| !toBrightSignSdPath\(src\)\.startsWith\('SD:\/'\)\) return/);
  assert.match(hook, /playableSrc: needsKey \? null : src/);
  for (const file of ['src/display-ui/DisplayVideoPlayer.tsx', 'src/components/home/HomeHeroVideo.tsx']) {
    const source = read(file);
    assert.match(source, /playableSrc: playSrc/);
    assert.match(source, /if \(!video \|\| !playSrc\) return/);
    assert.ok(source.indexOf("video.setAttribute('EncryptionKey'") < source.indexOf('video.src = playSrc'));
  }
  const offlineSrc = read('src/hooks/useOfflineVideoSrc.ts');
  assert.match(offlineSrc, /resolved\.mediaVersionId === mediaVersionId/);
  assert.match(read('src/pages/Home.tsx'), /<HomeHeroVideo[\s\S]+?paused=\{sessionOpen\}/);
});

test('registry restore times out instead of hanging playback', async () => {
  const { api } = boot({
    readEntry: () => new Promise(() => {}),
  });
  api.markEncryptedMediaCached('asset');
  const started = Date.now();
  assert.equal(await api.restoreHtmlPlaybackKey('asset'), 'timeout');
  assert.ok(Date.now() - started >= 4_500);
  assert.equal(api.htmlPlaybackEncryption('asset'), null);
});

test('offline restore retries are bounded and HD226 uses only the existing local bridge fallback', () => {
  const hook = read('src/hooks/useHtmlPlaybackEncryption.ts');
  const hdLog = read('src/services/hdKeyLog.ts');
  const display = read('src/pages/display/HD226Display.tsx');
  const logsApi = read('src/services/deviceLogsApi.ts');
  const media = read('src/services/mediaEncryption.ts');
  assert.match(hook, /HTML_KEY_RESTORE_MAX_ATTEMPTS = 6/);
  assert.match(hook, /HTML_KEY_RESTORE_BACKOFF_MS = \[1_000, 2_000, 4_000, 8_000, 8_000\]/);
  assert.match(hook, /attempt >= HTML_KEY_RESTORE_MAX_ATTEMPTS/);
  assert.match(hook, /RETRY_EXHAUSTED/);
  assert.doesNotMatch(hook, /setInterval/);
  assert.match(media, /REGISTRY_READ_TIMEOUT_MS = 5_000/);
  assert.match(media, /return 'timeout'/);
  assert.match(media, /type: 'p6-media-key-request'/);
  assert.match(media, /type: 'p6-media-key-store'/);
  assert.match(media, /subscribeBsMessages/);
  assert.match(hook, /runtimeConfig\.hardwareProfile === 'HD226'/);
  assert.match(read('brightsign/autorun.brs'), /HandleP6MediaKeyRequest/);
  assert.match(read('brightsign/autorun.brs'), /p6-media-key-response/);
  assert.match(hdLog, /SD:\/perform6-hd-key\.log/);
  assert.match(hdLog, /HD_KEY_LOG_MAX_CHARS = 60_000/);
  assert.match(hdLog, /HD_KEY_LOG_KEEP_CHARS = 30_000/);
  assert.match(hdLog, /secretLogged=0/);
  assert.doesNotMatch(hdLog, /perform6-led\.log/);
  assert.doesNotMatch(hdLog, /getSharedMessagePort|PostBSMessage/);
  assert.match(hdLog, /SECRET_PATTERN = \/keyHex\|ivHex\|EncryptionKey\/i/);
  assert.match(display, /left: '1.25rem'/);
  assert.match(display, /Restoring playback key/);
  assert.match(logsApi, /readHdKeyLogUploadEntries/);
  assert.match(logsApi, /trimHdKeyLogUploaded/);
  assert.match(logsApi, /loggedAt: entry.loggedAt/);
});

test('HD key log cap keeps the newest tail and upload parser preserves original timestamps', async () => {
  const logCode = ts.transpileModule(read('src/services/hdKeyLog.ts'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS },
  }).outputText;
  const files = new Map();
  const context = {
    exports: {},
    Date,
    require(id) {
      if (id === '../platform/brightSignNode') {
        return {
          toNodeSdPath: (sdPath) => sdPath.replace('SD:/', '/storage/sd/'),
          getNodeFs: () => ({
            existsSync: (path) => files.has(path),
            readFileSync: (path) => files.get(path) ?? '',
            writeFileSync: (path, data) => files.set(path, String(data)),
          }),
        };
      }
      throw new Error(`unexpected require ${id}`);
    },
  };
  vm.runInNewContext(logCode, context);
  const api = context.exports;
  const capped = api.capHdKeyLogText(`${'a'.repeat(60_001)}`);
  assert.equal(capped.length, 30_000);
  const line = api.formatHdKeyLogLine(
    { state: 'TIMEOUT', asset: 'day-27', attempt: 2, maxAttempts: 6 },
    '2026-12-19T08:14:22.031Z',
  );
  assert.equal(
    line,
    '2026-12-19T08:14:22.031Z|HD226|MEDIA|HD_KEY|state=TIMEOUT|asset=day-27|attempt=2/6|secretLogged=0',
  );
  const parsed = api.parseHdKeyLogLine(line);
  assert.equal(parsed.loggedAt, '2026-12-19T08:14:22.031Z');
  assert.match(parsed.message, /^\[Perform6\] HD226\|MEDIA\|HD_KEY\|state=TIMEOUT/);
  api.appendHdKeyLog({ state: 'KEY_MISSING', asset: 'day-27', attempt: 6, maxAttempts: 6 });
  api.appendHdKeyLog({ state: 'RETRY_EXHAUSTED', asset: 'day-27', attempt: 6, reason: 'KEY_MISSING' });
  const uploaded = api.readHdKeyLogUploadEntries();
  assert.equal(uploaded.length, 2);
  api.trimHdKeyLogUploaded([uploaded[0].line]);
  assert.equal(api.readHdKeyLogUploadEntries().length, 1);
  assert.equal(api.readHdKeyLogUploadEntries()[0].message.includes('RETRY_EXHAUSTED'), true);
});
