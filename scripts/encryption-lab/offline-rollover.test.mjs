import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
import { rotationDayForInstant } from '../../src/services/scheduleClock.ts';
import * as clock from '../../src/services/scheduleClock.ts';

function loadService(name, dependencies, globals = {}) {
  const filename = `src/services/${name}.ts`;
  const { outputText } = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    fileName: filename,
  });
  const exports = {};
  vm.runInNewContext(outputText, {
    exports,
    require: (dependency) => {
      assert.ok(dependency in dependencies, dependency);
      return dependencies[dependency];
    },
    ...globals,
  });
  return exports;
}

const runtimeManifest = loadService('manifest', {
  '../config/runtime': { runtimeConfig: { apiBaseUrl: 'https://example.invalid/api/v1' }, CLUSTER_MEMBERS: ['DEVICE_A'] },
  '../shared/displayTarget': {},
  './scheduleClock': clock,
});

test('a cached 36-day schedule rolls from day 36 to day 1 on the next civil date', () => {
  const start = '2026-01-01';
  const day36 = new Date('2026-02-05T15:00:00.000Z');
  const day1 = new Date('2026-02-06T15:00:00.000Z');
  assert.equal(rotationDayForInstant(start, day36, 'UTC', 36), 36);
  assert.equal(rotationDayForInstant(start, day1, 'UTC', 36), 1);
});

test('gym local midnight changes the cached day before UTC midnight', () => {
  const start = '2026-01-01';
  const evening = new Date('2026-02-06T03:30:00.000Z');
  assert.equal(rotationDayForInstant(start, evening, 'UTC', 36), 1);
  assert.equal(rotationDayForInstant(start, evening, 'America/New_York', 36), 36);
});

test('offline slot selection uses the recomputed day instead of the first cached clip', () => {
  const items = [
    { day: 36, mediaVersionId: 'day-36' },
    { day: 1, mediaVersionId: 'day-1' },
  ];
  const slot = { isRotating: true, items };
  const start = '2026-01-01';
  const today = rotationDayForInstant(start, new Date('2026-02-06T15:00:00.000Z'), 'UTC', 36);
  assert.equal(runtimeManifest.pickVideoForSlot(slot, today).mediaVersionId, 'day-1');
  assert.equal(runtimeManifest.pickVideoForSlot(slot, 2), null);
  assert.equal(runtimeManifest.pickVideoForSlot({ ...slot, isRotating: false }, 2).mediaVersionId, 'day-36');
});

test('verified schedule works until facility midnight and legacy manifests cannot extend it', () => {
  const storage = new Map();
  let now = new Date('2026-02-06T04:59:59Z');
  class MockDate extends Date {
    constructor() { super(now.valueOf()); }
    static now() { return now.valueOf(); }
  }
  const cache = loadService('playbackManifestCache', {
    './manifest': { buildRuntimeManifest: () => ({ screens: [] }) },
    './scheduleClock': clock,
  }, {
    Date: MockDate,
    localStorage: {
      setItem: (key, value) => storage.set(key, value),
      getItem: (key) => storage.get(key),
      removeItem: (key) => storage.delete(key),
    },
  });
  const syncData = {
    device: { scheduleTimeZone: 'America/New_York' },
    schedule: [{ date: '2026-02-05', rotationDay: 36 }],
  };
  assert.equal(cache.loadOfflinePlayback('HD226').state, 'empty');
  storage.set('perform6-playback-manifest', JSON.stringify({
    savedAt: now.toISOString(),
    manifest: { version: 'old-build', screens: [] },
    source: syncData,
  }));
  assert.equal(cache.loadOfflinePlayback('HD226').state, 'unavailable');
  cache.savePlaybackManifestCache({ version: 'full-sync', screens: [] }, syncData, 'HD226');
  assert.equal(cache.loadOfflinePlayback('HD226').state, 'ready');
  now = new Date('2026-02-06T05:00:00Z');
  assert.equal(cache.loadOfflinePlayback('HD226').state, 'unavailable');
  cache.savePlaybackManifestCache({ version: 'legacy', screens: [] }, null, 'XT2145');
  assert.equal(cache.loadOfflinePlayback('XT2145').state, 'unavailable');
});
