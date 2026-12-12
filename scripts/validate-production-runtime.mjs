#!/usr/bin/env node
import { spawnSync } from 'node:child_process';

function run(command, args) {
  const result = spawnSync(command, args, {
    cwd: process.cwd(),
    env: { ...process.env, SKIP_R2_UPLOAD: '1', SKIP_XT_OTA_ASSERT: '0' },
    stdio: 'inherit',
  });
  if (result.error) console.error(`[production-runtime] ${result.error.message}`);
  if (result.status !== 0) process.exit(result.status ?? 1);
}

function npmRun(script) {
  // npm provides its JS entry point when invoked through `npm run`. This
  // avoids spawning npm.cmd directly on Windows.
  const npmEntry = process.env.npm_execpath;
  if (npmEntry) run(process.execPath, [npmEntry, 'run', script]);
  else run('npm', ['run', script]);
}

npmRun('typecheck');
run(process.execPath, [
  '--test',
  'scripts/encryption-lab/offline-persistence.test.mjs',
  'scripts/encryption-lab/offline-html-key-restore.test.mjs',
  'scripts/encryption-lab/production-media-encryption.test.mjs',
  'scripts/encryption-lab/card-recovery.test.mjs',
  'scripts/sync-completion-regression.test.mjs',
]);
run(process.execPath, [
  '--experimental-strip-types',
  '--test',
  'scripts/encryption-lab/offline-rollover.test.mjs',
]);
npmRun('release:zip:xt2145:fitness');
npmRun('release:zip:xt2145:golf');
npmRun('release:zip:hd226');

console.log('[production-runtime] PASS: static, offline, encryption, and package gates');
console.log('[production-runtime] Physical-player validation remains required; see docs/REAL-PLAYER-VALIDATION.md');
