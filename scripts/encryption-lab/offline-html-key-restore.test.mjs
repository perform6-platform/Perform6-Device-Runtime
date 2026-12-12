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

function boot({ storage = new Map(), readEntry, online = false } = {}) {
  const reads = [];
  const posts = [];
  const logs = [];
  let moduleLoads = 0;
  const context = {
    exports: {},
    require(id) {
      if (id === '../platform/bsMessagePort') {
        return {
          getSharedMessagePort() {
            assert.ok(online, 'offline restoration must never use the bridge');
            return { PostBSMessage: (message) => posts.push(message.type) };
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
    window: { dispatchEvent() {} },
    CustomEvent: class {},
    console: { info: (...args) => logs.push(args), warn: (...args) => logs.push(args) },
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
