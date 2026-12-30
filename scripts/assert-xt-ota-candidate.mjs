#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { listZipEntryNames } from './posix-zip.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const safeBaseline = 'c7011b5';
const version = process.argv[2];
const packageFolder = process.argv[3]
  ? path.resolve(root, process.argv[3])
  : version
    ? path.join(root, 'releases', 'xt2145', `perform6-xt2145-${version}`)
    : '';
const zipPath = process.argv[4]
  ? path.resolve(root, process.argv[4])
  : version
    ? `${packageFolder}.zip`
    : '';

function fail(message) {
  console.error(`[xt-ota-safety] FAIL: ${message}`);
  process.exit(1);
}

function git(args, options = {}) {
  return execFileSync('git', args, {
    cwd: root,
    encoding: options.encoding ?? 'utf8',
  });
}

function sha256(body) {
  return crypto.createHash('sha256').update(body).digest('hex');
}

function listFiles(folder, relative = '') {
  const result = [];
  for (const name of fs.readdirSync(path.join(folder, relative)).sort()) {
    const rel = path.posix.join(relative, name);
    const absolute = path.join(folder, rel);
    const stat = fs.lstatSync(absolute);
    if (stat.isSymbolicLink()) fail(`symbolic link is forbidden in OTA package: ${rel}`);
    if (stat.isDirectory()) result.push(...listFiles(folder, rel));
    else if (stat.isFile()) result.push(rel);
    else fail(`unsupported package entry: ${rel}`);
  }
  return result;
}

const brightScriptBuiltins = new Set(
  [
    'asc', 'chr', 'copyfile', 'createdirectory', 'createobject',
    'deletedirectory', 'deletefile', 'formatjson', 'getglobalaa', 'instr',
    'int', 'lcase', 'left', 'len', 'matchfiles', 'mid', 'movefile',
    'parsejson', 'readasciifile', 'right', 'sleep', 'str', 'stri', 'type',
    'ucase', 'val', 'wait', 'writeasciifile',
  ],
);

function unresolvedBrightScriptCalls(source) {
  const definitions = new Set(
    [...source.matchAll(/^\s*(?:Function|Sub)\s+([A-Za-z_]\w*)\s*\(/gim)]
      .map((match) => match[1].toLowerCase()),
  );
  const code = source
    .replace(/"(?:""|[^"])*"/g, '""')
    .replace(/'.*$/gm, '');
  const calls = new Set();
  for (const match of code.matchAll(/(?<![.\w])([A-Za-z_]\w*)\s*\(/g)) {
    calls.add(match[1]);
  }
  const keywords = new Set(['if', 'for', 'while', 'function', 'sub', 'return']);
  return [...calls]
    .filter((name) => {
      const lower = name.toLowerCase();
      return !definitions.has(lower) && !brightScriptBuiltins.has(lower) && !keywords.has(lower);
    })
    .sort();
}

if (!version || !packageFolder || !zipPath) {
  fail('usage: node scripts/assert-xt-ota-candidate.mjs <version> [package-folder] [zip]');
}
if (!/^\d+\.\d+\.\d+$/.test(version)) fail(`invalid semantic version: ${version}`);
if (version === '1.5.43') {
  fail('1.5.43 is quarantined: proposed message-port designs failed the pre-install safety audit');
}
if (!fs.existsSync(packageFolder)) fail(`package folder missing: ${packageFolder}`);
if (!fs.existsSync(zipPath)) fail(`package ZIP missing: ${zipPath}`);

try {
  execFileSync('git', ['merge-base', '--is-ancestor', safeBaseline, 'HEAD'], {
    cwd: root,
    stdio: 'ignore',
  });
} catch {
  fail(`HEAD is not descended from safe baseline ${safeBaseline}`);
}

// This clean-card release may change only the media-pool bootstrap. Startup,
// OTA, heartbeat, recovery, playback and UI control remain the field-proven
// 1.5.23 implementation.
// Version-specific reviewed dormant probe; never a blanket autorun exemption.
const reviewedProbeHashesByVersion = {
  // Version-only rebuild of the exact 1.5.55 field-confirmed encryption
  // runtime. These hashes deliberately match 1.5.55 byte for byte.
  '1.5.59': {
    'brightsign/autorun.brs': '22008bdb09a63f92716661786aa1585dca09a053dbc3a644f7346dabe75fd30c',
    'brightsign/encryption-test/perform6-encrypted-probe.p6enc': '63ecf15060f348f9d6dc5ebf391b6cdcd0a672a2b4233acb2d43597e6ceba7c7',
    'src/platform/bsMessagePort.ts': 'f89c56c0df586b86e4f13fd1f00a8d88fd5fc625fdb9ecc9985ec336e029d44b',
    'src/platform/ledPlaybackFile.ts': '0b2c954d9ed398510b939da6c950d1db6b1a14483f0ca569d29a5db6f375824d',
    'src/platform/xtOutputBridge.ts': '77a13ff96c98d3ec80da534af31f53d864b230028304c664c2622cd8a331ee55',
    'src/services/autorunCapabilities.ts': '1b02ab696b1b49a0f94f0b6e2d4b1b465a6b5fc3d2105fbc7dd7b0905d39e998',
    'src/services/autorunDiag.ts': '54db79cc9f8c156a9042b1c0422f4024772f4319852a6b0f7cff89891d609a27',
    'src/services/bridgeKeepalive.ts': '75425ab1433feb1b0f3d74a2b5596ba18bf5974347c4fe33fce87f7520a6616c',
    'src/services/deviceRemoteControl.ts': '3e1e28e52ae24ef41ea941dca7ba51eea34d70e856502ad14036d93621989d76',
    'src/services/encryptedPlaybackInteropProbe.ts': '679ef0a620995a04d8f6496ee774978a7640eb2c6b970e31b89059d2283dc655',
    'src/services/mediaEncryption.ts': 'f592b880a89986d8344e322ed8a9475abdd4587aec1f6f24cf36cdf4eec8ac1c',
    'src/services/mediaRealize.ts': '0e6afe6c6be84e500e29ce9ef60145eb341d50419fc9a7c4347084ed93fd2dc2',
    'src/services/mediaKeyInteropProbe.ts': '197263f9db72f163798efd358df3969096861f6553416eabbf4cd94944fc86e5',
    'src/services/otaAssetPool.ts': '00d541c4c50c5b7549446eb7615fa5b9abfc0d25f518c575b33ade262a410834',
    'src/services/remoteCommandBridge.ts': 'c774f1915d59842ae56fce9d7401899954548ad4126457b452f4c0017234e0c5',
    'src/services/sdCacheBridge.ts': 'c78bac1e12f9496db2c749da25d55bafc8d814e9c8d0d5c748c5aade2fc279be',
    'src/services/sync.ts': '2f1e8208b81bbe48575a5747b83d6f162c0b7d9830c7006319c1752cfcfe38b8',
    'src/services/syncEngine.ts': 'bf8fe806e7a86efa2f77c3cc9274944d3cd84979e624c81dacedd2e9e5d95b4d',
    'src/shared/types/api.ts': 'c04ebb8863456aab1ea0e573940bd4319cac0e6850db9b1ac7bc1a9e5b9148c5',
  },
  '1.5.55': {
    'brightsign/autorun.brs': '22008bdb09a63f92716661786aa1585dca09a053dbc3a644f7346dabe75fd30c',
    'brightsign/encryption-test/perform6-encrypted-probe.p6enc': '63ecf15060f348f9d6dc5ebf391b6cdcd0a672a2b4233acb2d43597e6ceba7c7',
    'src/platform/bsMessagePort.ts': 'f89c56c0df586b86e4f13fd1f00a8d88fd5fc625fdb9ecc9985ec336e029d44b',
    'src/platform/ledPlaybackFile.ts': '0b2c954d9ed398510b939da6c950d1db6b1a14483f0ca569d29a5db6f375824d',
    'src/platform/xtOutputBridge.ts': '77a13ff96c98d3ec80da534af31f53d864b230028304c664c2622cd8a331ee55',
    'src/services/autorunCapabilities.ts': '1b02ab696b1b49a0f94f0b6e2d4b1b465a6b5fc3d2105fbc7dd7b0905d39e998',
    'src/services/autorunDiag.ts': '54db79cc9f8c156a9042b1c0422f4024772f4319852a6b0f7cff89891d609a27',
    'src/services/bridgeKeepalive.ts': '75425ab1433feb1b0f3d74a2b5596ba18bf5974347c4fe33fce87f7520a6616c',
    'src/services/encryptedPlaybackInteropProbe.ts': '679ef0a620995a04d8f6496ee774978a7640eb2c6b970e31b89059d2283dc655',
    'src/services/mediaEncryption.ts': 'f592b880a89986d8344e322ed8a9475abdd4587aec1f6f24cf36cdf4eec8ac1c',
    'src/services/mediaKeyInteropProbe.ts': '197263f9db72f163798efd358df3969096861f6553416eabbf4cd94944fc86e5',
    'src/services/otaAssetPool.ts': '00d541c4c50c5b7549446eb7615fa5b9abfc0d25f518c575b33ade262a410834',
    'src/services/sdCacheBridge.ts': 'c78bac1e12f9496db2c749da25d55bafc8d814e9c8d0d5c748c5aade2fc279be',
    'src/services/sync.ts': '2f1e8208b81bbe48575a5747b83d6f162c0b7d9830c7006319c1752cfcfe38b8',
    'src/services/syncEngine.ts': 'bf8fe806e7a86efa2f77c3cc9274944d3cd84979e624c81dacedd2e9e5d95b4d',
    'src/shared/types/api.ts': 'c04ebb8863456aab1ea0e573940bd4319cac0e6850db9b1ac7bc1a9e5b9148c5',
  },
  '1.5.54': {
    'brightsign/autorun.brs': '22008bdb09a63f92716661786aa1585dca09a053dbc3a644f7346dabe75fd30c',
    'brightsign/encryption-test/perform6-encrypted-probe.p6enc': '63ecf15060f348f9d6dc5ebf391b6cdcd0a672a2b4233acb2d43597e6ceba7c7',
    'src/platform/bsMessagePort.ts': 'f89c56c0df586b86e4f13fd1f00a8d88fd5fc625fdb9ecc9985ec336e029d44b',
    'src/platform/ledPlaybackFile.ts': '0b2c954d9ed398510b939da6c950d1db6b1a14483f0ca569d29a5db6f375824d',
    'src/platform/xtOutputBridge.ts': '77a13ff96c98d3ec80da534af31f53d864b230028304c664c2622cd8a331ee55',
    'src/services/autorunCapabilities.ts': '1b02ab696b1b49a0f94f0b6e2d4b1b465a6b5fc3d2105fbc7dd7b0905d39e998',
    'src/services/autorunDiag.ts': '54db79cc9f8c156a9042b1c0422f4024772f4319852a6b0f7cff89891d609a27',
    'src/services/bridgeKeepalive.ts': '75425ab1433feb1b0f3d74a2b5596ba18bf5974347c4fe33fce87f7520a6616c',
    'src/services/encryptedPlaybackInteropProbe.ts': '679ef0a620995a04d8f6496ee774978a7640eb2c6b970e31b89059d2283dc655',
    'src/services/mediaEncryption.ts': 'f592b880a89986d8344e322ed8a9475abdd4587aec1f6f24cf36cdf4eec8ac1c',
    'src/services/mediaKeyInteropProbe.ts': '197263f9db72f163798efd358df3969096861f6553416eabbf4cd94944fc86e5',
    'src/services/otaAssetPool.ts': '00d541c4c50c5b7549446eb7615fa5b9abfc0d25f518c575b33ade262a410834',
    'src/services/sdCacheBridge.ts': '92095b4f66b29af4c8d26d5c9c1561838175191787f2360275b60595102d92cf',
    'src/services/sync.ts': '2f1e8208b81bbe48575a5747b83d6f162c0b7d9830c7006319c1752cfcfe38b8',
    'src/services/syncEngine.ts': 'e376031b90d5c008864b2994e0425dfa56d2a7fa15baa916602452e7ac120b6d',
    'src/shared/types/api.ts': 'c04ebb8863456aab1ea0e573940bd4319cac0e6850db9b1ac7bc1a9e5b9148c5',
  },
  '1.5.53': {
    'brightsign/autorun.brs': '22008bdb09a63f92716661786aa1585dca09a053dbc3a644f7346dabe75fd30c',
    'brightsign/encryption-test/perform6-encrypted-probe.p6enc': '63ecf15060f348f9d6dc5ebf391b6cdcd0a672a2b4233acb2d43597e6ceba7c7',
    'src/platform/bsMessagePort.ts': 'f89c56c0df586b86e4f13fd1f00a8d88fd5fc625fdb9ecc9985ec336e029d44b',
    'src/platform/ledPlaybackFile.ts': '0b2c954d9ed398510b939da6c950d1db6b1a14483f0ca569d29a5db6f375824d',
    'src/platform/xtOutputBridge.ts': '77a13ff96c98d3ec80da534af31f53d864b230028304c664c2622cd8a331ee55',
    'src/services/autorunCapabilities.ts': '1b02ab696b1b49a0f94f0b6e2d4b1b465a6b5fc3d2105fbc7dd7b0905d39e998',
    'src/services/autorunDiag.ts': '54db79cc9f8c156a9042b1c0422f4024772f4319852a6b0f7cff89891d609a27',
    'src/services/bridgeKeepalive.ts': '75425ab1433feb1b0f3d74a2b5596ba18bf5974347c4fe33fce87f7520a6616c',
    'src/services/encryptedPlaybackInteropProbe.ts': '679ef0a620995a04d8f6496ee774978a7640eb2c6b970e31b89059d2283dc655',
    'src/services/mediaEncryption.ts': 'f592b880a89986d8344e322ed8a9475abdd4587aec1f6f24cf36cdf4eec8ac1c',
    'src/services/mediaKeyInteropProbe.ts': '197263f9db72f163798efd358df3969096861f6553416eabbf4cd94944fc86e5',
    'src/services/otaAssetPool.ts': '00d541c4c50c5b7549446eb7615fa5b9abfc0d25f518c575b33ade262a410834',
    'src/services/sync.ts': '2f1e8208b81bbe48575a5747b83d6f162c0b7d9830c7006319c1752cfcfe38b8',
    'src/services/syncEngine.ts': 'e376031b90d5c008864b2994e0425dfa56d2a7fa15baa916602452e7ac120b6d',
    'src/shared/types/api.ts': 'c04ebb8863456aab1ea0e573940bd4319cac0e6850db9b1ac7bc1a9e5b9148c5',
  },
  '1.5.52': {
    'brightsign/autorun.brs': '90cfb4ef984401b36c99023d24888ae99d2880a748cde69ad35e35c9dd4bf91f',
    'brightsign/encryption-test/perform6-encrypted-probe.p6enc': '63ecf15060f348f9d6dc5ebf391b6cdcd0a672a2b4233acb2d43597e6ceba7c7',
    'src/platform/bsMessagePort.ts': 'f89c56c0df586b86e4f13fd1f00a8d88fd5fc625fdb9ecc9985ec336e029d44b',
    'src/platform/ledPlaybackFile.ts': '0b2c954d9ed398510b939da6c950d1db6b1a14483f0ca569d29a5db6f375824d',
    'src/platform/xtOutputBridge.ts': '77a13ff96c98d3ec80da534af31f53d864b230028304c664c2622cd8a331ee55',
    'src/services/autorunCapabilities.ts': '1b02ab696b1b49a0f94f0b6e2d4b1b465a6b5fc3d2105fbc7dd7b0905d39e998',
    'src/services/autorunDiag.ts': '54db79cc9f8c156a9042b1c0422f4024772f4319852a6b0f7cff89891d609a27',
    'src/services/bridgeKeepalive.ts': '75425ab1433feb1b0f3d74a2b5596ba18bf5974347c4fe33fce87f7520a6616c',
    'src/services/encryptedPlaybackInteropProbe.ts': '679ef0a620995a04d8f6496ee774978a7640eb2c6b970e31b89059d2283dc655',
    'src/services/mediaEncryption.ts': 'f592b880a89986d8344e322ed8a9475abdd4587aec1f6f24cf36cdf4eec8ac1c',
    'src/services/mediaKeyInteropProbe.ts': '197263f9db72f163798efd358df3969096861f6553416eabbf4cd94944fc86e5',
    'src/services/otaAssetPool.ts': '00d541c4c50c5b7549446eb7615fa5b9abfc0d25f518c575b33ade262a410834',
    'src/services/sync.ts': '2f1e8208b81bbe48575a5747b83d6f162c0b7d9830c7006319c1752cfcfe38b8',
    'src/services/syncEngine.ts': 'e376031b90d5c008864b2994e0425dfa56d2a7fa15baa916602452e7ac120b6d',
    'src/shared/types/api.ts': 'c04ebb8863456aab1ea0e573940bd4319cac0e6850db9b1ac7bc1a9e5b9148c5',
  },
  '1.5.51': {
    'brightsign/autorun.brs': '6a112fa2a627e6267379373f1d93b5c37d773caaa708991175511a6dd85147df',
    'brightsign/encryption-test/perform6-encrypted-probe.p6enc': '63ecf15060f348f9d6dc5ebf391b6cdcd0a672a2b4233acb2d43597e6ceba7c7',
    'src/contexts/RuntimeContext.tsx': '193926d6b81519e974cf9f49acc686a2c5958580783e0a10830c6ac85b683532',
    'src/platform/bsMessagePort.ts': 'f89c56c0df586b86e4f13fd1f00a8d88fd5fc625fdb9ecc9985ec336e029d44b',
    'src/platform/ledPlaybackFile.ts': '0b2c954d9ed398510b939da6c950d1db6b1a14483f0ca569d29a5db6f375824d',
    'src/platform/xtOutputBridge.ts': '77a13ff96c98d3ec80da534af31f53d864b230028304c664c2622cd8a331ee55',
    'src/services/autorunCapabilities.ts': '1b02ab696b1b49a0f94f0b6e2d4b1b465a6b5fc3d2105fbc7dd7b0905d39e998',
    'src/services/autorunDiag.ts': '54db79cc9f8c156a9042b1c0422f4024772f4319852a6b0f7cff89891d609a27',
    'src/services/bridgeKeepalive.ts': '75425ab1433feb1b0f3d74a2b5596ba18bf5974347c4fe33fce87f7520a6616c',
    'src/services/encryptedPlaybackInteropProbe.ts': '679ef0a620995a04d8f6496ee774978a7640eb2c6b970e31b89059d2283dc655',
    'src/services/mediaEncryption.ts': 'f592b880a89986d8344e322ed8a9475abdd4587aec1f6f24cf36cdf4eec8ac1c',
    'src/services/otaAssetPool.ts': '00d541c4c50c5b7549446eb7615fa5b9abfc0d25f518c575b33ade262a410834',
    'src/services/sync.ts': '2f1e8208b81bbe48575a5747b83d6f162c0b7d9830c7006319c1752cfcfe38b8',
    'src/services/syncEngine.ts': 'e376031b90d5c008864b2994e0425dfa56d2a7fa15baa916602452e7ac120b6d',
    'src/shared/types/api.ts': 'c04ebb8863456aab1ea0e573940bd4319cac0e6850db9b1ac7bc1a9e5b9148c5',
  },
  '1.5.50': {
    'brightsign/autorun.brs': 'f898ac9ec1828c6e45350ab229d17a740fd744e361e5926df2f73f07a458adae',
    'src/platform/bsMessagePort.ts': 'f89c56c0df586b86e4f13fd1f00a8d88fd5fc625fdb9ecc9985ec336e029d44b',
    'src/platform/ledPlaybackFile.ts': '0b2c954d9ed398510b939da6c950d1db6b1a14483f0ca569d29a5db6f375824d',
    'src/platform/xtOutputBridge.ts': '77a13ff96c98d3ec80da534af31f53d864b230028304c664c2622cd8a331ee55',
    'src/services/autorunCapabilities.ts': '1b02ab696b1b49a0f94f0b6e2d4b1b465a6b5fc3d2105fbc7dd7b0905d39e998',
    'src/services/autorunDiag.ts': '54db79cc9f8c156a9042b1c0422f4024772f4319852a6b0f7cff89891d609a27',
    'src/services/bridgeKeepalive.ts': '75425ab1433feb1b0f3d74a2b5596ba18bf5974347c4fe33fce87f7520a6616c',
    'src/services/mediaEncryption.ts': 'f592b880a89986d8344e322ed8a9475abdd4587aec1f6f24cf36cdf4eec8ac1c',
    'src/services/otaAssetPool.ts': '00d541c4c50c5b7549446eb7615fa5b9abfc0d25f518c575b33ade262a410834',
    'src/services/sync.ts': '2f1e8208b81bbe48575a5747b83d6f162c0b7d9830c7006319c1752cfcfe38b8',
    'src/services/syncEngine.ts': 'e376031b90d5c008864b2994e0425dfa56d2a7fa15baa916602452e7ac120b6d',
    'src/shared/types/api.ts': 'c04ebb8863456aab1ea0e573940bd4319cac0e6850db9b1ac7bc1a9e5b9148c5',
  },
  '1.5.49': {
    'brightsign/autorun.brs': '390e9c0991956f7c5e36589461f8e53ec61a85111493aa47c9cc553a1ce79662',
    'src/platform/bsMessagePort.ts': 'f89c56c0df586b86e4f13fd1f00a8d88fd5fc625fdb9ecc9985ec336e029d44b',
    'src/platform/ledPlaybackFile.ts': '0b2c954d9ed398510b939da6c950d1db6b1a14483f0ca569d29a5db6f375824d',
    'src/platform/xtOutputBridge.ts': '77a13ff96c98d3ec80da534af31f53d864b230028304c664c2622cd8a331ee55',
    'src/services/autorunCapabilities.ts': '1b02ab696b1b49a0f94f0b6e2d4b1b465a6b5fc3d2105fbc7dd7b0905d39e998',
    'src/services/autorunDiag.ts': '54db79cc9f8c156a9042b1c0422f4024772f4319852a6b0f7cff89891d609a27',
    'src/services/bridgeKeepalive.ts': '75425ab1433feb1b0f3d74a2b5596ba18bf5974347c4fe33fce87f7520a6616c',
    'src/services/mediaEncryption.ts': 'f592b880a89986d8344e322ed8a9475abdd4587aec1f6f24cf36cdf4eec8ac1c',
    'src/services/otaAssetPool.ts': '00d541c4c50c5b7549446eb7615fa5b9abfc0d25f518c575b33ade262a410834',
    'src/services/sync.ts': '2f1e8208b81bbe48575a5747b83d6f162c0b7d9830c7006319c1752cfcfe38b8',
    'src/services/syncEngine.ts': 'e376031b90d5c008864b2994e0425dfa56d2a7fa15baa916602452e7ac120b6d',
    'src/shared/types/api.ts': 'c04ebb8863456aab1ea0e573940bd4319cac0e6850db9b1ac7bc1a9e5b9148c5',
  },
  '1.5.48': {
    'brightsign/autorun.brs': '8da4309d521998404b9689ae272988b905d9dc8a4d5e7b45bf44cdf8c6bb8e13',
    'src/platform/bsMessagePort.ts': 'f89c56c0df586b86e4f13fd1f00a8d88fd5fc625fdb9ecc9985ec336e029d44b',
    'src/platform/ledPlaybackFile.ts': '0b2c954d9ed398510b939da6c950d1db6b1a14483f0ca569d29a5db6f375824d',
    'src/platform/xtOutputBridge.ts': '77a13ff96c98d3ec80da534af31f53d864b230028304c664c2622cd8a331ee55',
    'src/services/autorunCapabilities.ts': '3a8120f1e6665ed7cefd2a73e13fa77dd9b25e8272ea08aea30f7b8f0167ad1e',
    'src/services/autorunDiag.ts': '54db79cc9f8c156a9042b1c0422f4024772f4319852a6b0f7cff89891d609a27',
    'src/services/bridgeKeepalive.ts': '75425ab1433feb1b0f3d74a2b5596ba18bf5974347c4fe33fce87f7520a6616c',
    'src/services/mediaEncryption.ts': 'f592b880a89986d8344e322ed8a9475abdd4587aec1f6f24cf36cdf4eec8ac1c',
    'src/services/otaAssetPool.ts': '00d541c4c50c5b7549446eb7615fa5b9abfc0d25f518c575b33ade262a410834',
    'src/services/sync.ts': '2f1e8208b81bbe48575a5747b83d6f162c0b7d9830c7006319c1752cfcfe38b8',
    'src/services/syncEngine.ts': 'e376031b90d5c008864b2994e0425dfa56d2a7fa15baa916602452e7ac120b6d',
    'src/shared/types/api.ts': 'c04ebb8863456aab1ea0e573940bd4319cac0e6850db9b1ac7bc1a9e5b9148c5',
  },
  '1.5.47': {
    'brightsign/autorun.brs': '8da4309d521998404b9689ae272988b905d9dc8a4d5e7b45bf44cdf8c6bb8e13',
    'src/platform/bsMessagePort.ts': 'f89c56c0df586b86e4f13fd1f00a8d88fd5fc625fdb9ecc9985ec336e029d44b',
    'src/platform/ledPlaybackFile.ts': '0b2c954d9ed398510b939da6c950d1db6b1a14483f0ca569d29a5db6f375824d',
    'src/platform/xtOutputBridge.ts': 'd8d4ab87b697e10b02f76ffb810aaf493c8d674aac268e09cccef033b038000c',
    'src/services/autorunCapabilities.ts': '3a8120f1e6665ed7cefd2a73e13fa77dd9b25e8272ea08aea30f7b8f0167ad1e',
    'src/services/autorunDiag.ts': '54db79cc9f8c156a9042b1c0422f4024772f4319852a6b0f7cff89891d609a27',
    'src/services/bridgeKeepalive.ts': '75425ab1433feb1b0f3d74a2b5596ba18bf5974347c4fe33fce87f7520a6616c',
    'src/services/mediaEncryption.ts': 'f592b880a89986d8344e322ed8a9475abdd4587aec1f6f24cf36cdf4eec8ac1c',
    'src/services/otaAssetPool.ts': '00d541c4c50c5b7549446eb7615fa5b9abfc0d25f518c575b33ade262a410834',
    'src/services/sync.ts': '2f1e8208b81bbe48575a5747b83d6f162c0b7d9830c7006319c1752cfcfe38b8',
    'src/services/syncEngine.ts': 'e376031b90d5c008864b2994e0425dfa56d2a7fa15baa916602452e7ac120b6d',
    'src/shared/types/api.ts': 'c04ebb8863456aab1ea0e573940bd4319cac0e6850db9b1ac7bc1a9e5b9148c5',
  },
  '1.5.46': {
    'brightsign/autorun.brs': 'dbb7a0b695373f4e8eba33b6cf4e486e6e831af6a20f3eb3b2b6e6b86872b475',
    'brightsign/encryption-test/perform6-encrypted-probe.p6enc': '63ecf15060f348f9d6dc5ebf391b6cdcd0a672a2b4233acb2d43597e6ceba7c7',
    'src/services/autorunCapabilities.ts': '90659ef642585235750f9992ac03c6f2f0060d0bdcb5a802f6693da2e57ddf18',
    'src/services/autorunDiag.ts': '54db79cc9f8c156a9042b1c0422f4024772f4319852a6b0f7cff89891d609a27',
    'src/platform/bsMessagePort.ts': 'de895c2ca5e410b7c65453acb1cb3109d4e7484b0905fc1ddde53ae98c6e578e',
    'src/contexts/RuntimeContext.tsx': '8ce3bd9b13795f2409c88da6355ed727af130a3c50755797985174f2d8053ba8',
    'src/services/mediaKeyInteropProbe.ts': '197263f9db72f163798efd358df3969096861f6553416eabbf4cd94944fc86e5',
    'src/services/encryptedPlaybackInteropProbe.ts': 'f31a513fbe8e1f02b440bb3ded8ff51c92c67997a35953639e75553678767ba3',
    'src/services/otaAssetPool.ts': '00d541c4c50c5b7549446eb7615fa5b9abfc0d25f518c575b33ade262a410834',
  },
  '1.5.45': {
    'brightsign/autorun.brs': '9a65467777f8b87c363ba07539cae6c5c1f8c02a079732d5e2792f5b2fd6b6c8',
    'brightsign/encryption-test/perform6-encrypted-probe.p6enc': '63ecf15060f348f9d6dc5ebf391b6cdcd0a672a2b4233acb2d43597e6ceba7c7',
    'src/services/autorunCapabilities.ts': '90659ef642585235750f9992ac03c6f2f0060d0bdcb5a802f6693da2e57ddf18',
    'src/services/autorunDiag.ts': '54db79cc9f8c156a9042b1c0422f4024772f4319852a6b0f7cff89891d609a27',
    'src/platform/bsMessagePort.ts': 'de895c2ca5e410b7c65453acb1cb3109d4e7484b0905fc1ddde53ae98c6e578e',
    'src/contexts/RuntimeContext.tsx': 'aa540a2686e9196942f4699d9d4bc1ba344614106a8e76e76c24eef5db2ce0e3',
    'src/services/mediaKeyInteropProbe.ts': '197263f9db72f163798efd358df3969096861f6553416eabbf4cd94944fc86e5',
    'src/services/encryptedPlaybackInteropProbe.ts': '730ff2046c10c45fb924d09fabc0eebb9b2b3376cdd00e97a15f59056ccff5e0',
    'src/services/otaAssetPool.ts': '00d541c4c50c5b7549446eb7615fa5b9abfc0d25f518c575b33ade262a410834',
  },
  '1.5.44': {
    'brightsign/autorun.brs': 'd6cf42737f1c5bac4c7c560f5fec01b848e61a00ea223df002f886567ca09925',
    'src/services/autorunCapabilities.ts': '90659ef642585235750f9992ac03c6f2f0060d0bdcb5a802f6693da2e57ddf18',
    'src/services/autorunDiag.ts': '54db79cc9f8c156a9042b1c0422f4024772f4319852a6b0f7cff89891d609a27',
    'src/platform/bsMessagePort.ts': 'de895c2ca5e410b7c65453acb1cb3109d4e7484b0905fc1ddde53ae98c6e578e',
    'src/contexts/RuntimeContext.tsx': '05bf98fa1191ad032f7f3adc08555ce53b9a081d916f43ad18025eb2dc523785',
    'src/services/mediaKeyInteropProbe.ts': '197263f9db72f163798efd358df3969096861f6553416eabbf4cd94944fc86e5',
    'src/services/otaAssetPool.ts': '00d541c4c50c5b7549446eb7615fa5b9abfc0d25f518c575b33ade262a410834',
  },
  '1.5.43': {
    'brightsign/autorun.brs': '194241b87b8e6bd83c887fd6d3185028c94be2c5f650884667ee4e110ca9882e',
    'src/services/autorunCapabilities.ts': '90659ef642585235750f9992ac03c6f2f0060d0bdcb5a802f6693da2e57ddf18',
    'src/services/autorunDiag.ts': '54db79cc9f8c156a9042b1c0422f4024772f4319852a6b0f7cff89891d609a27',
    'src/platform/bsMessagePort.ts': '9d976eae072ac7677c8bec1c230f6bb1cf0679a6900df829d319949200191d0c',
  },
  '1.5.42': {
    'brightsign/autorun.brs': '194241b87b8e6bd83c887fd6d3185028c94be2c5f650884667ee4e110ca9882e',
    'src/services/autorunCapabilities.ts': '90659ef642585235750f9992ac03c6f2f0060d0bdcb5a802f6693da2e57ddf18',
    'src/services/autorunDiag.ts': '54db79cc9f8c156a9042b1c0422f4024772f4319852a6b0f7cff89891d609a27',
    'src/platform/bsMessagePort.ts': '0b58864dacf00709d238569d1cf969bb9ae2be0d561d8a19a46cd582ff1adb34',
  },
  '1.5.41': {
    'brightsign/autorun.brs': '2d40d2fbb128ae14b9e85871052eb3c0add51df7305e95e593a2f0b8e9d0a9d3',
    'src/services/autorunCapabilities.ts': '90659ef642585235750f9992ac03c6f2f0060d0bdcb5a802f6693da2e57ddf18',
    'src/services/autorunDiag.ts': '54db79cc9f8c156a9042b1c0422f4024772f4319852a6b0f7cff89891d609a27',
    'src/platform/bsMessagePort.ts': '0b58864dacf00709d238569d1cf969bb9ae2be0d561d8a19a46cd582ff1adb34',
  },
  '1.5.40': {
    'brightsign/autorun.brs': 'fb9f8c736f4179e088da6a26f75aef2a1bf9cec1e03ce531b43f7a368ff0532a',
    'src/services/autorunCapabilities.ts': '90659ef642585235750f9992ac03c6f2f0060d0bdcb5a802f6693da2e57ddf18',
    'src/services/autorunDiag.ts': '54db79cc9f8c156a9042b1c0422f4024772f4319852a6b0f7cff89891d609a27',
    'src/platform/bsMessagePort.ts': '0b58864dacf00709d238569d1cf969bb9ae2be0d561d8a19a46cd582ff1adb34',
  },
  '1.5.39': {
    'brightsign/autorun.brs': 'fb9f8c736f4179e088da6a26f75aef2a1bf9cec1e03ce531b43f7a368ff0532a',
    'src/services/autorunCapabilities.ts': '90659ef642585235750f9992ac03c6f2f0060d0bdcb5a802f6693da2e57ddf18',
    'src/services/autorunDiag.ts': '54db79cc9f8c156a9042b1c0422f4024772f4319852a6b0f7cff89891d609a27',
    'src/platform/bsMessagePort.ts': '46c7e899d47cd6addf2591ae8b0d601eae1cbcb9105d4c742855460837afbf14',
  },
  '1.5.38': {
    'brightsign/autorun.brs': '692369fa51ed33a53fbea4e92e85864f5f99ba78e6c010807e3ccb50ef0aa306',
    'src/services/autorunCapabilities.ts': '90659ef642585235750f9992ac03c6f2f0060d0bdcb5a802f6693da2e57ddf18',
    'src/services/autorunDiag.ts': '54db79cc9f8c156a9042b1c0422f4024772f4319852a6b0f7cff89891d609a27',
  },
  '1.5.36': {
    'brightsign/autorun.brs': '15a18cf7d16a1b03e1221a4666b96947e3808756f171aa4460ed4bb421b118d3',
    'src/services/autorunCapabilities.ts': '8a3de78f7be7077de6e8fd405b627b63a7bacd10d4fb9406c44db9419205e476',
  },
  '1.5.37': {
    'brightsign/autorun.brs': 'f5318ea1f2d9ba7f7a80107bda578a3ff21b334a74ea13bbeea8c1fbaaa68dbf',
    'src/services/autorunCapabilities.ts': '90659ef642585235750f9992ac03c6f2f0060d0bdcb5a802f6693da2e57ddf18',
  },
};
// 1.5.61 keeps the field-confirmed 1.5.60 runtime surface and changes only
// autorun command arbitration: stale XT nonces are ignored and duplicate
// encrypted commands update transport state without restarting the decoder.
reviewedProbeHashesByVersion['1.5.61'] = {
  ...reviewedProbeHashesByVersion['1.5.59'],
  'brightsign/autorun.brs': '5703ee9cfa687ec7a7017a1c7850d648de343b0c5612963fee121ec83b8ce40a',
  'src/services/assetPoolBootstrap.ts': 'f0506e2936cbd95297876c1730a0d39368d0d12d34f6a77c96318719144f1b63',
  'src/services/mediaAssetPool.ts': 'a1af3dd30be3a8ba05540091ae84486a46ec6eac1d117135f2829e2a0d00024c',
};
// 1.5.62 retains the exact 1.5.61 autorun/startup/OTA surface. Its reviewed
// JS-only delta restores commands after a Chromium reload, coalesces readiness
// replays, and supplies BrightSign's documented AES-CTR attributes to HDMI-1.
reviewedProbeHashesByVersion['1.5.62'] = {
  ...reviewedProbeHashesByVersion['1.5.61'],
  'src/components/home/HomeHeroVideo.tsx': 'ba8d828bd1d559ae7fadceee4fede2689aade99bb8251723b5dd7b6a02e3ce9d',
  'src/platform/xtOutputBridge.ts': 'a39c77d8848febdd33da2e6457af21c5a8fb711eb806f299123a19498eacff5b',
  'src/services/mediaEncryption.ts': '9b26a7a25a555c7edbb2b880d814da33a70a1e8feb49ce9b00b51fb6fa75d913',
  'src/stores/runtimeStore.ts': '860528e4a8bb4d297046a5f2f4f346f8c1dad4afca269dfba1b4f236ef40ebcb',
};
// 1.5.63 retains the exact 1.5.62 startup/OTA/playback surface and normalizes
// the lowercase status keys emitted by BrightScript before nonce recovery.
reviewedProbeHashesByVersion['1.5.63'] = {
  ...reviewedProbeHashesByVersion['1.5.62'],
  'src/platform/ledPlaybackFile.ts': '883902057f718c1d661b239f0868d074c0314855f37d920a59b55c528eb9b30a',
};
// 1.5.64: sync progress reporting + BrightSign-safe physical media eviction
// (perform6-media unlink + protectAssets retain). Startup/OTA/encryption
// surfaces reviewed and hash-pinned to current tree.
reviewedProbeHashesByVersion['1.5.64'] = {
  'brightsign/autorun.brs': '9fcec16f2be1ea74ba371a09321dc00ddbcb0c7f094471112264d4546130a51f',
  'brightsign/encryption-test/perform6-encrypted-probe.p6enc': '63ecf15060f348f9d6dc5ebf391b6cdcd0a672a2b4233acb2d43597e6ceba7c7',
  'src/components/home/HomeHeroVideo.tsx': '90d9d955c02aab6db3f592ca44a8b7d4dc0d30127a68894940dbe3ac8aec84aa',
  'src/platform/bsMessagePort.ts': 'ee7c1c294f98aa7880c8902c1ae6fafd1d432fc0d8fd34013a109b1e2151b7f1',
  'src/platform/ledPlaybackFile.ts': '4fc9af61aea1469632668b3fb55704663865498d199302e383dbfb5a620eb67c',
  'src/platform/xtOutputBridge.ts': '08cae0b7a09751a0f79dff7b1f6a9fb1ac775f9ecc8bce82a1d02de66f942bf1',
  'src/services/assetPoolBootstrap.ts': 'ae7471d7faf4b2418777719f2f6ae2e07c6959295f3b6b9ce88fbdf6f0b360a1',
  'src/services/autorunCapabilities.ts': '8f48a37c8481d4fcb200dd653893e1755fb91ec6dbd942bfe11f5f3019b2015b',
  'src/services/autorunDiag.ts': 'd41ad236519bb8fa9d4d0dce7a1f9e13a20c53f930fdfdc88f1012d7969f69ca',
  'src/services/bridgeKeepalive.ts': '63b4c97c6669b37994ef1f1f78c213798c65a74d192100cf02edad8f7ae2edba',
  'src/services/deviceRemoteControl.ts': '70901922e8bd9458ed8aebe94b4cea53f113b5524645cadf814a44a437ba30f9',
  'src/services/encryptedPlaybackInteropProbe.ts': '6923380d879ca0f009437db8e72589b2544f1f264a7c972a6924349a32d6b820',
  'src/services/index.ts': '45c7f06507fe653506fd1b56f3da9243df3f1d687efdea7d866eb3388d14dfe9',
  'src/services/media.ts': 'f121a6d86e152e75aa7ba50785fb64555a30459dc30c353c3ab62110ca50e501',
  'src/services/mediaAssetPool.ts': '53a79439e77dd51083b176d60be7cce224b92cb01b1e06fe3adb0bbe8a6dfc33',
  'src/services/mediaEncryption.ts': '2571ed275325231aa94a7a6e72fe0aabce5550c0b5e1882f871e8db27680c9d9',
  'src/services/mediaEvict.ts': 'ccf3104c66b219dea0c3dee9759b5b1edb8a197de9aa7ad2d966c9c4f44bc4d8',
  'src/services/mediaKeyInteropProbe.ts': '4424b4c2592d2179954dfefdfebf15d49f5e29ed59a270a61a09a4761b9fd217',
  'src/services/mediaRealize.ts': '7eed5925155ae48b01b70c54119d64cb004fef77f0f288f662ad5c40d382e67b',
  'src/services/otaAssetPool.ts': '2884abcbbfb1a28ff8880e260a79bf97d59bb32c2e274474465a753973405e74',
  'src/services/remoteCommandBridge.ts': 'ad5e138ec2269be085b603250868ef50a88dfe39d6d6c5ee80403c66dd8b27bb',
  'src/services/sdCacheBridge.ts': '168cd42b1b5488915ec82aa316e8d0709c38c10278d5ad4d937fd9046656a598',
  'src/services/sync.ts': '24a09eebfc9067855aee2ad47d6002f562c17e3b55f699307cd39d5903b8a70d',
  'src/services/syncEngine.ts': 'ee5f771573f15bd8fa44f99de8a5f69f301d6948f2082c0b44d5cb15ee125fe6',
  'src/shared/types/api.ts': '0bd6c1fddc6b2e3382b662d61aea90a21445a2efc5f80cc0d986821df5bd0ab2',
  'src/stores/runtimeStore.ts': '16f15bbab57bc1e050e142a606c1bc80f6580861e84ed2713610772d526c475d',
};
// 1.5.68: packaging bump of current main tree (no autorun delta). Includes
// redesign UI files (SessionModal/index.css) that diverge from 1.5.23 baseline.
reviewedProbeHashesByVersion['1.5.68'] = {
  'brightsign/autorun.brs': '9fcec16f2be1ea74ba371a09321dc00ddbcb0c7f094471112264d4546130a51f',
  'brightsign/encryption-test/perform6-encrypted-probe.p6enc': '63ecf15060f348f9d6dc5ebf391b6cdcd0a672a2b4233acb2d43597e6ceba7c7',
  'src/components/home/HomeHeroVideo.tsx': '90d9d955c02aab6db3f592ca44a8b7d4dc0d30127a68894940dbe3ac8aec84aa',
  'src/components/ui/SessionModal.tsx': 'e3b6f047af09e09998241b2fc2aba9c3fbd0f3d63cba27f04cb79e1fa03f3254',
  'src/index.css': 'e196efa569651bbc92910e823af2dde7b7f6ab15db2a32a7ebc079bd981adef3',
  'src/platform/bsMessagePort.ts': 'ee7c1c294f98aa7880c8902c1ae6fafd1d432fc0d8fd34013a109b1e2151b7f1',
  'src/platform/ledPlaybackFile.ts': '4fc9af61aea1469632668b3fb55704663865498d199302e383dbfb5a620eb67c',
  'src/platform/xtOutputBridge.ts': '08cae0b7a09751a0f79dff7b1f6a9fb1ac775f9ecc8bce82a1d02de66f942bf1',
  'src/services/assetPoolBootstrap.ts': 'ae7471d7faf4b2418777719f2f6ae2e07c6959295f3b6b9ce88fbdf6f0b360a1',
  'src/services/autorunCapabilities.ts': '8f48a37c8481d4fcb200dd653893e1755fb91ec6dbd942bfe11f5f3019b2015b',
  'src/services/autorunDiag.ts': 'd41ad236519bb8fa9d4d0dce7a1f9e13a20c53f930fdfdc88f1012d7969f69ca',
  'src/services/bridgeKeepalive.ts': '63b4c97c6669b37994ef1f1f78c213798c65a74d192100cf02edad8f7ae2edba',
  'src/services/deviceRemoteControl.ts': '70901922e8bd9458ed8aebe94b4cea53f113b5524645cadf814a44a437ba30f9',
  'src/services/encryptedPlaybackInteropProbe.ts': '6923380d879ca0f009437db8e72589b2544f1f264a7c972a6924349a32d6b820',
  'src/services/index.ts': '45c7f06507fe653506fd1b56f3da9243df3f1d687efdea7d866eb3388d14dfe9',
  'src/services/media.ts': 'f121a6d86e152e75aa7ba50785fb64555a30459dc30c353c3ab62110ca50e501',
  'src/services/mediaAssetPool.ts': '53a79439e77dd51083b176d60be7cce224b92cb01b1e06fe3adb0bbe8a6dfc33',
  'src/services/mediaEncryption.ts': '2571ed275325231aa94a7a6e72fe0aabce5550c0b5e1882f871e8db27680c9d9',
  'src/services/mediaEvict.ts': 'ccf3104c66b219dea0c3dee9759b5b1edb8a197de9aa7ad2d966c9c4f44bc4d8',
  'src/services/mediaKeyInteropProbe.ts': '4424b4c2592d2179954dfefdfebf15d49f5e29ed59a270a61a09a4761b9fd217',
  'src/services/mediaRealize.ts': '7eed5925155ae48b01b70c54119d64cb004fef77f0f288f662ad5c40d382e67b',
  'src/services/otaAssetPool.ts': '2884abcbbfb1a28ff8880e260a79bf97d59bb32c2e274474465a753973405e74',
  'src/services/remoteCommandBridge.ts': 'ad5e138ec2269be085b603250868ef50a88dfe39d6d6c5ee80403c66dd8b27bb',
  'src/services/sdCacheBridge.ts': '168cd42b1b5488915ec82aa316e8d0709c38c10278d5ad4d937fd9046656a598',
  'src/services/sync.ts': '24a09eebfc9067855aee2ad47d6002f562c17e3b55f699307cd39d5903b8a70d',
  'src/services/syncEngine.ts': 'ee5f771573f15bd8fa44f99de8a5f69f301d6948f2082c0b44d5cb15ee125fe6',
  'src/shared/types/api.ts': '0bd6c1fddc6b2e3382b662d61aea90a21445a2efc5f80cc0d986821df5bd0ab2',
  'src/stores/runtimeStore.ts': '16f15bbab57bc1e050e142a606c1bc80f6580861e84ed2713610772d526c475d',
};
// 1.5.70: weekly eviction harden + Clear-SD playback freeze + AssetPool progress
// reporting (index fallback / batch counters). Autorun only gains force-idle on
// media clear — OTA / encrypt / watchdog timeouts unchanged.
reviewedProbeHashesByVersion['1.5.70'] = {
  'brightsign/autorun.brs': 'fecb1da8bfd73b88959f96dec1f78ab50822afde89b9ba1e0a43a75cceb76abf',
  'brightsign/encryption-test/perform6-encrypted-probe.p6enc': '63ecf15060f348f9d6dc5ebf391b6cdcd0a672a2b4233acb2d43597e6ceba7c7',
  'src/components/home/HomeHeroVideo.tsx': '90d9d955c02aab6db3f592ca44a8b7d4dc0d30127a68894940dbe3ac8aec84aa',
  'src/components/ui/SessionModal.tsx': 'e3b6f047af09e09998241b2fc2aba9c3fbd0f3d63cba27f04cb79e1fa03f3254',
  'src/hooks/useOfflineVideoSrc.ts': '8223f784bbe92e89325cfd6ab8825e3c8cf14f2afa5a94f2644ba3fe74d0a37f',
  'src/hooks/useTouchProgramGate.ts': '9e79cd1f54338aadb43e9d4a0e8625be35c6cc93a5e68ffe2127c91d1e9d59fd',
  'src/index.css': 'e196efa569651bbc92910e823af2dde7b7f6ab15db2a32a7ebc079bd981adef3',
  'src/pages/Home.tsx': '5dcd07e842f1b41865cf95997ee3f51dfa69704d030831fe32097d34fcac1759',
  'src/platform/bsMessagePort.ts': 'ee7c1c294f98aa7880c8902c1ae6fafd1d432fc0d8fd34013a109b1e2151b7f1',
  'src/platform/ledPlaybackFile.ts': 'cadcec20160c5a14f854500e8e8135aa4ff49b9963fd7369048fbc80e49a47fd',
  'src/platform/xcOutputBridge.ts': '2a5f8b63bbeff5f491680302446292b73b8b15ad6fb38ec7c20b90b52e8cff05',
  'src/platform/xtOutputBridge.ts': '55c8d312d1ae90087f5bfd5cc9cd529075a4311f17ff78405f7148be813f5ade',
  'src/services/assetPoolBootstrap.ts': 'ae7471d7faf4b2418777719f2f6ae2e07c6959295f3b6b9ce88fbdf6f0b360a1',
  'src/services/autorunCapabilities.ts': '8f48a37c8481d4fcb200dd653893e1755fb91ec6dbd942bfe11f5f3019b2015b',
  'src/services/autorunDiag.ts': 'd41ad236519bb8fa9d4d0dce7a1f9e13a20c53f930fdfdc88f1012d7969f69ca',
  'src/services/bridgeKeepalive.ts': '63b4c97c6669b37994ef1f1f78c213798c65a74d192100cf02edad8f7ae2edba',
  'src/services/deviceRemoteControl.ts': '1928edf745dce1b15d33386d48a0ecb1259e4e29572aeb8ab2afb5d835994438',
  'src/services/encryptedPlaybackInteropProbe.ts': '6923380d879ca0f009437db8e72589b2544f1f264a7c972a6924349a32d6b820',
  'src/services/index.ts': '45c7f06507fe653506fd1b56f3da9243df3f1d687efdea7d866eb3388d14dfe9',
  'src/services/media.ts': '2507089bc0f2737ecc8a51cb3b3f06644e7a36287c3ba8e2c2f553a29cf09ee5',
  'src/services/mediaAssetPool.ts': '0a3098ac001058fdf64642cd3d91640fc189bdb75cc2b808ea5b82a5f427d2ca',
  'src/services/mediaEncryption.ts': '2571ed275325231aa94a7a6e72fe0aabce5550c0b5e1882f871e8db27680c9d9',
  'src/services/mediaEvict.ts': '977f282b22b5338571cafebaf2340036794560533a333ad60b8c80b1690921ab',
  'src/services/mediaKeyInteropProbe.ts': '4424b4c2592d2179954dfefdfebf15d49f5e29ed59a270a61a09a4761b9fd217',
  'src/services/mediaRealize.ts': '7eed5925155ae48b01b70c54119d64cb004fef77f0f288f662ad5c40d382e67b',
  'src/services/otaAssetPool.ts': '2884abcbbfb1a28ff8880e260a79bf97d59bb32c2e274474465a753973405e74',
  'src/services/remoteCommandBridge.ts': 'ad5e138ec2269be085b603250868ef50a88dfe39d6d6c5ee80403c66dd8b27bb',
  'src/services/sdCacheBridge.ts': '8e56b49e04e1c99995619301cf7d6e8b3e07e263cd78bf1047e1d35e991cb1e2',
  'src/services/sync.ts': '24a09eebfc9067855aee2ad47d6002f562c17e3b55f699307cd39d5903b8a70d',
  'src/services/syncEngine.ts': 'd903037247d1d9f0e5e07d0b397696afc3be42072213308b0b02680fb1c31069',
  'src/shared/types/api.ts': '0cf8df405bc4123d994a0eee56b15d401255e997f77eadff7e59dd7a4bd7a437',
  'src/stores/runtimeStore.ts': '16f15bbab57bc1e050e142a606c1bc80f6580861e84ed2713610772d526c475d',
};
// 1.5.71: packaging bump of 1.5.70 with pulled Device UI styling only
// (index.css, Home.tsx, SessionModal.tsx). OTA / encrypt / AssetPool / evict
// bytes match 1.5.70 exactly.
reviewedProbeHashesByVersion['1.5.71'] = {
  'brightsign/autorun.brs': 'fecb1da8bfd73b88959f96dec1f78ab50822afde89b9ba1e0a43a75cceb76abf',
  'brightsign/encryption-test/perform6-encrypted-probe.p6enc': '63ecf15060f348f9d6dc5ebf391b6cdcd0a672a2b4233acb2d43597e6ceba7c7',
  'src/components/home/HomeHeroVideo.tsx': '90d9d955c02aab6db3f592ca44a8b7d4dc0d30127a68894940dbe3ac8aec84aa',
  'src/components/ui/SessionModal.tsx': 'e3055eaba78caf91ac44dc53d0791d032cfd6a3b0715f2ff4aef837d08b0a17b',
  'src/hooks/useOfflineVideoSrc.ts': '8223f784bbe92e89325cfd6ab8825e3c8cf14f2afa5a94f2644ba3fe74d0a37f',
  'src/hooks/useTouchProgramGate.ts': '9e79cd1f54338aadb43e9d4a0e8625be35c6cc93a5e68ffe2127c91d1e9d59fd',
  'src/index.css': '73df6ea525f423d6ebf25418a341324a3fff9e97ae6e186cbb703fc8f6e77616',
  'src/pages/Home.tsx': '386b83c9b79b8002f4d62b07d3c5a17dffd21beec15acb8b74df6c3000cbe4a9',
  'src/platform/bsMessagePort.ts': 'ee7c1c294f98aa7880c8902c1ae6fafd1d432fc0d8fd34013a109b1e2151b7f1',
  'src/platform/ledPlaybackFile.ts': 'cadcec20160c5a14f854500e8e8135aa4ff49b9963fd7369048fbc80e49a47fd',
  'src/platform/xcOutputBridge.ts': '2a5f8b63bbeff5f491680302446292b73b8b15ad6fb38ec7c20b90b52e8cff05',
  'src/platform/xtOutputBridge.ts': '55c8d312d1ae90087f5bfd5cc9cd529075a4311f17ff78405f7148be813f5ade',
  'src/services/assetPoolBootstrap.ts': 'ae7471d7faf4b2418777719f2f6ae2e07c6959295f3b6b9ce88fbdf6f0b360a1',
  'src/services/autorunCapabilities.ts': '8f48a37c8481d4fcb200dd653893e1755fb91ec6dbd942bfe11f5f3019b2015b',
  'src/services/autorunDiag.ts': 'd41ad236519bb8fa9d4d0dce7a1f9e13a20c53f930fdfdc88f1012d7969f69ca',
  'src/services/bridgeKeepalive.ts': '63b4c97c6669b37994ef1f1f78c213798c65a74d192100cf02edad8f7ae2edba',
  'src/services/deviceRemoteControl.ts': '1928edf745dce1b15d33386d48a0ecb1259e4e29572aeb8ab2afb5d835994438',
  'src/services/encryptedPlaybackInteropProbe.ts': '6923380d879ca0f009437db8e72589b2544f1f264a7c972a6924349a32d6b820',
  'src/services/index.ts': '45c7f06507fe653506fd1b56f3da9243df3f1d687efdea7d866eb3388d14dfe9',
  'src/services/media.ts': '2507089bc0f2737ecc8a51cb3b3f06644e7a36287c3ba8e2c2f553a29cf09ee5',
  'src/services/mediaAssetPool.ts': '0a3098ac001058fdf64642cd3d91640fc189bdb75cc2b808ea5b82a5f427d2ca',
  'src/services/mediaEncryption.ts': '2571ed275325231aa94a7a6e72fe0aabce5550c0b5e1882f871e8db27680c9d9',
  'src/services/mediaEvict.ts': '977f282b22b5338571cafebaf2340036794560533a333ad60b8c80b1690921ab',
  'src/services/mediaKeyInteropProbe.ts': '4424b4c2592d2179954dfefdfebf15d49f5e29ed59a270a61a09a4761b9fd217',
  'src/services/mediaRealize.ts': '7eed5925155ae48b01b70c54119d64cb004fef77f0f288f662ad5c40d382e67b',
  'src/services/otaAssetPool.ts': '2884abcbbfb1a28ff8880e260a79bf97d59bb32c2e274474465a753973405e74',
  'src/services/remoteCommandBridge.ts': 'ad5e138ec2269be085b603250868ef50a88dfe39d6d6c5ee80403c66dd8b27bb',
  'src/services/sdCacheBridge.ts': '8e56b49e04e1c99995619301cf7d6e8b3e07e263cd78bf1047e1d35e991cb1e2',
  'src/services/sync.ts': '24a09eebfc9067855aee2ad47d6002f562c17e3b55f699307cd39d5903b8a70d',
  'src/services/syncEngine.ts': 'd903037247d1d9f0e5e07d0b397696afc3be42072213308b0b02680fb1c31069',
  'src/shared/types/api.ts': '0cf8df405bc4123d994a0eee56b15d401255e997f77eadff7e59dd7a4bd7a437',
  'src/stores/runtimeStore.ts': '16f15bbab57bc1e050e142a606c1bc80f6580861e84ed2713610772d526c475d',
};
// 1.5.72: approved Figma correction layered on the 1.5.70 field runtime.
// Startup, OTA, heartbeat, recovery, playback, encryption and media-pool
// sources remain byte-identical to 1.5.70; only HDMI-1 UI sources/assets differ.
reviewedProbeHashesByVersion['1.5.72'] = {
  'brightsign/autorun.brs': '611b78cfe48383f6e3d2718314669d8bd94e5275920e694be10ed5476ba7b5c0',
  'brightsign/encryption-test/perform6-encrypted-probe.p6enc': '63ecf15060f348f9d6dc5ebf391b6cdcd0a672a2b4233acb2d43597e6ceba7c7',
  'src/assets/Perform6-approved-chevron.png': '74c5a1f458ec4dcb23f360d4750f08c28706bdc02a0dbce3e81a367c0bd02d0e',
  'src/assets/Perform6-approved-clock.png': 'd2a78f15140935e020eeb40c07054c9554d0770f5d24f7881182b6f18ee9b277',
  'src/assets/Perform6-approved-logo.svg': 'c0d4588ebfd194a15550679e1efc6089ad3f5e5961cc70a912231f5c7d2796a2',
  'src/assets/fonts/Inter-Light.woff2': 'e111a1e2ad914ccda9179b95e83fb10234dd52a1932e0b93c480476227983fd9',
  'src/components/home/HomeHeroVideo.tsx': 'ba8d828bd1d559ae7fadceee4fede2689aade99bb8251723b5dd7b6a02e3ce9d',
  'src/components/ui/CardContent.tsx': 'f1df05086e33cc3f4bcb421c6adb514ab5451b560c6415b35f5dbcfd47a5b4ab',
  'src/components/ui/DisplayVolumeControl.tsx': '919a50f1d37eaee1f793753c35f5ea101cd6dd911f22900ea186cc7a4a69c12e',
  'src/components/ui/Logo.tsx': '83c929ca044a44ddb79582bc4c183b9769c5e33d62655f37d8c747037bcdcb91',
  'src/components/ui/SessionModal.tsx': 'b49d9cf9e666adab85f2364846eae9871017fced7fe3380a849195ca2c096273',
  'src/components/ui/VideoPlayingModal.tsx': '25d5da51de2f6d94a70d9f6e001d919e78bf667709a1208c55a12b8414b58433',
  'src/hooks/useOfflineVideoSrc.ts': '2f44334501802eac11ba4d74887367cc138d2d511fcb73c01f663330a795bcc7',
  'src/hooks/useTouchProgramGate.ts': 'efc8d841b41b7006a5087493ec27564de19e465ae15ca3e6da8f9a4b0b6b336e',
  'src/index.css': '5f253a249fba8a220316d061d685854adec67ed34a8f13b9044ad164c6a27b2d',
  'src/lib/fullProgram.ts': 'cdfffa10a96350c55036623f0efd694eadbee6a28bf52c5c2416e4a6b296de89',
  'src/lib/phase1.ts': '6b4b16f3fa072d90af74193afbfad32f4d37c50e8b832149c202bedd3e1c4ea2',
  'src/lib/phase2.ts': 'daaa27fc53ead61a3b6ac1683ea1e18455fa267cf2b269e7da3f7c4abe764bbb',
  'src/pages/Home.tsx': 'f2121c22b362c3b3a4390c102a0978c5e151b7d45fe36de4b0ff80c5cc21a8fa',
  'src/platform/bsMessagePort.ts': 'f89c56c0df586b86e4f13fd1f00a8d88fd5fc625fdb9ecc9985ec336e029d44b',
  'src/platform/ledPlaybackFile.ts': '8db7b85287e3bc8503cfb64ac25c08f149863d2503d974d2320beca571f5a3e5',
  'src/platform/xcOutputBridge.ts': 'a4f6e78294c18d32cecc51106b6e09cfc8132a46f26c399c718c3b9413747f89',
  'src/platform/xtOutputBridge.ts': '02748028f681da70ead587f596a76398f5ec85d64b4b2abb4ab7b803d60eb809',
  'src/services/assetPoolBootstrap.ts': 'f0506e2936cbd95297876c1730a0d39368d0d12d34f6a77c96318719144f1b63',
  'src/services/autorunCapabilities.ts': '1b02ab696b1b49a0f94f0b6e2d4b1b465a6b5fc3d2105fbc7dd7b0905d39e998',
  'src/services/autorunDiag.ts': '54db79cc9f8c156a9042b1c0422f4024772f4319852a6b0f7cff89891d609a27',
  'src/services/bridgeKeepalive.ts': '75425ab1433feb1b0f3d74a2b5596ba18bf5974347c4fe33fce87f7520a6616c',
  'src/services/deviceRemoteControl.ts': 'e94df30c1564b8261cfe888d2972ab00707f0fc1d7b30592e6ab7205747b4b64',
  'src/services/encryptedPlaybackInteropProbe.ts': '679ef0a620995a04d8f6496ee774978a7640eb2c6b970e31b89059d2283dc655',
  'src/services/index.ts': 'ad3297632172aec92d3e052528a3fa9da8ed53b79a91460be157573fc0c76bb9',
  'src/services/media.ts': 'defb6d918877ed30087ca67bc60381b5471d863b25903e2623bab19e15cf0bc5',
  'src/services/mediaAssetPool.ts': 'b657ff920ce470641dcd0b64f0cfa4d7d57f891135f4e6f69b15698e0b666ab8',
  'src/services/mediaEncryption.ts': '9b26a7a25a555c7edbb2b880d814da33a70a1e8feb49ce9b00b51fb6fa75d913',
  'src/services/mediaEvict.ts': '56fa4d4e59347989ff74c26d5c3e4cc33602e80b8daf2d802ca85f3074cd8788',
  'src/services/mediaKeyInteropProbe.ts': '197263f9db72f163798efd358df3969096861f6553416eabbf4cd94944fc86e5',
  'src/services/mediaRealize.ts': '0e6afe6c6be84e500e29ce9ef60145eb341d50419fc9a7c4347084ed93fd2dc2',
  'src/services/otaAssetPool.ts': '00d541c4c50c5b7549446eb7615fa5b9abfc0d25f518c575b33ade262a410834',
  'src/services/remoteCommandBridge.ts': 'c774f1915d59842ae56fce9d7401899954548ad4126457b452f4c0017234e0c5',
  'src/services/sdCacheBridge.ts': '4c764a3779282a32cc20d20f6c58109a77eb8ba10bfde8e66d396db698402d76',
  'src/services/sync.ts': '2f1e8208b81bbe48575a5747b83d6f162c0b7d9830c7006319c1752cfcfe38b8',
  'src/services/syncEngine.ts': '281b967b81335df9d0af035e42ba491465106b7a551b444842fe3f79057e4e9c',
  'src/shared/types/api.ts': '3cdcc366b9ac755a262afd8a05ef13c92908211c15a884eefa6895cf659252bb',
  'src/stores/runtimeStore.ts': '860528e4a8bb4d297046a5f2f4f346f8c1dad4afca269dfba1b4f236ef40ebcb',
};
// 1.5.73: field-feedback layout correction layered on 1.5.72. Only the
// HDMI-1 overview modal component and CSS differ; every BrightSign/runtime,
// OTA, heartbeat, reboot, playback, encryption and media-pool source remains
// hash-identical to the reviewed 1.5.72 candidate.
reviewedProbeHashesByVersion['1.5.73'] = {
  ...reviewedProbeHashesByVersion['1.5.72'],
  'src/components/ui/SessionModal.tsx': 'd9124a71875e4b0677a37d0621488b34261f4548a24815c19b48af9c6b0b97e5',
  'src/index.css': 'e63cef0fff2ff02e1314f5a8caa6042e3f88a78c921a88bb3336d7e9260249af',
};
// 1.5.74: client-review geometry layered on the reviewed 1.5.73 runtime.
// Only HDMI-1 UI composition and the post-start simulator audit route differ;
// native startup, OTA, heartbeat, reboot, encryption, media and HDMI-2 remain
// hash-identical to the field-bootable 1.5.72/1.5.73 packages.
reviewedProbeHashesByVersion['1.5.74'] = {
  ...reviewedProbeHashesByVersion['1.5.73'],
  'src/bluefinClientReview.css': 'efa1cc82e8d0640e30d2629e2700395d86e9cb83778a7f0d4d5c9c7863c52224',
  'src/components/ui/SessionModal.tsx': 'ad66e45a942429fd7698bd0e14893ee10e2b3bc73f8beae61250ce467d2518ea',
  'src/components/ui/VideoPlayingModal.tsx': '279e11d1e3148584b2edceb501b6326b628b1bf16b85f60025422e57fbbeee26',
  'src/main.tsx': '670390daf92ac7222e83dfe85adccdc69f172451f8757673787e260a86399c95',
  'src/pages/Home.tsx': '16387157b883042c2d4e0227d0844acef9ff60a08ee713c75b73a5bab1099f38',
};
// 1.5.76: Gabe's 10/11 Bluefin review layered on the field-confirmed 1.5.75
// runtime. Only the HDMI-1 review stylesheet and one visible Start Here copy
// string differ; all device-control sources remain on the reviewed 1.5.74/
// field-working 1.5.75 chain.
reviewedProbeHashesByVersion['1.5.76'] = {
  ...reviewedProbeHashesByVersion['1.5.74'],
  'src/bluefinClientReview.css': '688d287bf24714403cebdd284d9ba8989254ee7db3da92d27d24bad4acb84d1d',
  'src/pages/Home.tsx': '82597d1eda5fd7a8fec89a719edd165972ab66ff433559244c36297e5b2e82d7',
};
// 1.5.77: Gabe's final 10/12 Home refinements layered on the field-confirmed
// 1.5.76 runtime. Only the HDMI-1 review stylesheet differs.
reviewedProbeHashesByVersion['1.5.77'] = {
  ...reviewedProbeHashesByVersion['1.5.76'],
  'src/bluefinClientReview.css': '6aec75a14fbf81ffe7e9bb44981de9d4b57a48db708cb5781db34d485b618fd7',
};
// 1.5.78: Gabe's final optical-spacing corrections layered on the
// field-confirmed 1.5.77 runtime. Only the HDMI-1 review stylesheet differs.
reviewedProbeHashesByVersion['1.5.78'] = {
  ...reviewedProbeHashesByVersion['1.5.77'],
  'src/bluefinClientReview.css': '7daf55f595b30834461ab8bd66fbda9694c38b25d74e2387eecc860f3417714b',
};
// 1.5.79: optical midpoint correction layered on the field-confirmed 1.5.78
// runtime. Only the left Home divider endpoint moves; every other runtime
// source remains hash-identical to 1.5.78.
reviewedProbeHashesByVersion['1.5.79'] = {
  ...reviewedProbeHashesByVersion['1.5.78'],
  'src/bluefinClientReview.css': '20c028764d7034c4ea8b973fa186e1bb1dde9981db9d1b18170e96530543ffa9',
};
// 1.5.80: Full Program volume-slider midpoint correction layered on the
// field-confirmed 1.5.79 runtime. Only the HDMI-1 review stylesheet differs.
reviewedProbeHashesByVersion['1.5.80'] = {
  ...reviewedProbeHashesByVersion['1.5.79'],
  'src/bluefinClientReview.css': 'd6fca4f905b881e2b9330e49da02fe276983822621f83be00e017ac40ba50a6f',
};
// 1.5.81: Fitness Home copy consistency and Gabe's supplied transparent
// vector logo layered on the field-confirmed 1.5.80 runtime. Only the Home
// logo frame is compensated for the new asset canvas; every device-control
// source and all reviewed card/divider/volume CSS remain unchanged.
reviewedProbeHashesByVersion['1.5.81'] = {
  ...reviewedProbeHashesByVersion['1.5.80'],
  'src/assets/Perform6-approved-logo.svg': '7b5fe0d1c25c96c808fe385f9192cb6b92a63404a12ad1581ed46da784a36ead',
  'src/index.css': '94cd8ed9e873ff398a5614b748935e95d3054204aabdf9ab8c22236cea15afad',
  'src/assets/pre-golf-icon.svg': 'f5ca1c902649c23bef06b01665584c73b57fc11397fc24a130a797f25185a7c6',
  'src/bluefinClientReview.css': '9341d7b271ae18930955f4eeff28229262e2ab615ba3cc65d457a7190cd95a30',
  'src/components/ui/CardContent.tsx': 'e1b3e978d5ae5174ff5978509c4a76340e18734b254de011f79ccc120ed9174d',
  'src/components/ui/PreGolfIcon.tsx': '53a046884bfc820fc793097b55ed53b53fbbfc2ec3e42b40c98879d012080ee1',
  'src/components/ui/SessionModal.tsx': 'dfdfd71d010ea3a546ff2127373b93c8bf979d78076ee002947fb3b640f60949',
  'src/components/ui/VideoPlayingModal.tsx': 'a48bfaf11ba48da54582f44281d27a8df4deb3641f33891648ff288a142a0a7e',
  'src/components/ui/index.ts': 'c69811f3753e15620a4899b917ee5a5c5bff24b207beca426324aba0993855b0',
  'src/config/experience.ts': '625c7cc75f3c3669f3f655c5e89f726d63a9c87a40615d79bec32335a6452b56',
  'src/lib/fullProgram.ts': 'e692279b22e382401c5f2aae3f2440d429a5b5e5fbabe857ef994965b7c8a9f5',
  'src/lib/phase1.ts': 'be3327859f94a8d39ea9029289c0ed7668d0f99fa65b822703334e667ec4f76d',
  'src/lib/phase2.ts': '17f2fd56d8f13a4abc0e266f2fff1ec9dadbb4ec89e944b3dc2ce7c790970d43',
  'src/pages/Home.tsx': '6508fb3020e59d331426e2d09e322a2cdb90743193fc3c5eec3807d55e7389eb',
  'src/vite-env.d.ts': 'b535a38253b1cfa56573b0fd0a503e052d23ca2eec029ac4532c0404713769ab',
};
// 2.1.3 uses the same reviewed runtime source as 1.5.81. The build-time
// edition flag changes only the copy and Pre-Golf presentation compiled into
// the web bundle; the BrightSign control path remains shared and hash-pinned.
reviewedProbeHashesByVersion['2.1.3'] = {
  ...reviewedProbeHashesByVersion['1.5.81'],
};
// 1.5.82: complete offline cold-boot recovery layered on the approved Fitness
// 1.5.81 UI. This includes the field-validated transport-failure fallback and
// reconnect sync from Golf 2.1.5; every presentation source remains unchanged.
reviewedProbeHashesByVersion['1.5.82'] = {
  ...reviewedProbeHashesByVersion['1.5.81'],
  'brightsign/autorun.brs': '323703d4c8e89464619ad4eae6fa361ded629a2388bd7d7111cacd4c371f0d9d',
  'src/components/status/DeviceStatusOverlay.tsx': '44e9fdcf0cd4465d8a2ee1a86ff26589514f5c183557bd7fe2c6de1348515a21',
  'src/contexts/RuntimeContext.tsx': '36c903c84c59d35f4ac7aee7fb8f8595473a359ffce172107c6a057e04841b49',
  'src/services/playbackManifestCache.ts': '5ce8ae5008dde13f8a554c191a59ae91f33e249ea8879dff3963fb736d7963e0',
  'src/services/syncEngine.ts': 'e7f80ef0a890b6e7b1a9d6617afcb054f21e2fdbd0dc29fec3c299abf8be0023',
};
// 2.1.4: the same offline cold-boot persistence contract applied to the
// approved Golf 2.1.3 presentation. Edition-specific UI is selected only by
// the build profile; the persistence implementation is shared with 1.5.82.
reviewedProbeHashesByVersion['2.1.4'] = {
  ...reviewedProbeHashesByVersion['1.5.82'],
};
// 2.1.5: completes the Golf offline state machine. Transport-level sync
// failures may use a valid cached manifest; reconnect returns to normal sync.
// OTA/autorun, presentation, playback, storage, and remote-control paths stay
// hash-pinned to the installed 2.1.4 candidate.
reviewedProbeHashesByVersion['2.1.5'] = {
  ...reviewedProbeHashesByVersion['2.1.4'],
  'src/components/status/DeviceStatusOverlay.tsx': '44e9fdcf0cd4465d8a2ee1a86ff26589514f5c183557bd7fe2c6de1348515a21',
  'src/contexts/RuntimeContext.tsx': '36c903c84c59d35f4ac7aee7fb8f8595473a359ffce172107c6a057e04841b49',
  'src/services/syncEngine.ts': 'e7f80ef0a890b6e7b1a9d6617afcb054f21e2fdbd0dc29fec3c299abf8be0023',
};
// 1.5.83: presentation-only download-state UX layered on the reviewed
// Fitness 1.5.82 offline runtime. Startup/control code remains byte-identical;
// only the approved boot logo and unavailable-program UI are changed.
reviewedProbeHashesByVersion['1.5.83'] = {
  ...reviewedProbeHashesByVersion['1.5.82'],
  'brightsign/led-idle.png': '8433cfdc17bd5b9c936ac0a6448a65be6c23433fcc51cc3f5d30deaa19bdfd59',
  'src/components/home/DownloadProgressOverlay.tsx': 'f8dcb79c12ed3081a2605bb347939f752a9a0a04a2ee486c72be5220376b653e',
  'src/components/status/BootSplash.tsx': '9369110d2824ceba6ff5811b9d83b17345506a61656dd91ec2b28f49202d6486',
  'src/components/status/DeviceStatusOverlay.tsx': '7096f6239ee0b90c4c208062235fbe867a2fb2be44e74228dbf15d55a0ed4226',
  'src/hooks/useTouchProgramGate.ts': '3d6e695979824c45e3ccfbc85615ac1f7111f70fe17d3d257b729301c9000107',
  'src/index.css': 'f8e094c7ba02248c832b56b3d76245eb6bd4cdfccc7f680c32c2b2029f94e2d9',
  'src/pages/Home.tsx': '64714c6ed76cdefbf48f9043ac5fb6dc6a8dbb7071b62cab9af7243019875d15',
};
// 2.1.6 compiles the identical reviewed source using the Golf presentation
// profile. The BrightSign startup/control path is shared with 1.5.83.
reviewedProbeHashesByVersion['2.1.6'] = {
  ...reviewedProbeHashesByVersion['1.5.83'],
};
// 2.1.7 is the deployable Golf release number for the already-reviewed 2.1.6
// presentation and 4K approved-vector idle artwork. No runtime source differs.
reviewedProbeHashesByVersion['2.1.7'] = {
  ...reviewedProbeHashesByVersion['2.1.6'],
};
// Fitness 1.5.82 and Golf 2.1.8 package the current gym-timezone schedule and
// offline day-map runtime. Older releases already copied the previous pin set,
// so this reassignment applies only to these two startup versions. Edition is
// selected by the build profile; the BrightSign source hashes are shared.
const currentScheduleRuntimeHashes = {
  'brightsign/autorun.brs': '581f4963e6072d1fdf46651c217530b4b7ef21fddd393c8b4bf4653f353965d4',
  'brightsign/encryption-test/perform6-encrypted-probe.p6enc': '63ecf15060f348f9d6dc5ebf391b6cdcd0a672a2b4233acb2d43597e6ceba7c7',
  'brightsign/led-idle.png': '8433cfdc17bd5b9c936ac0a6448a65be6c23433fcc51cc3f5d30deaa19bdfd59',
  'src/assets/Perform6-approved-chevron.png': '74c5a1f458ec4dcb23f360d4750f08c28706bdc02a0dbce3e81a367c0bd02d0e',
  'src/assets/Perform6-approved-clock.png': 'd2a78f15140935e020eeb40c07054c9554d0770f5d24f7881182b6f18ee9b277',
  'src/assets/Perform6-approved-logo.svg': 'ec2a03849ff6353a1827f7bdd65a2e88fd637ea7888e35f94ec7d3e738b2b84c',
  'src/assets/fonts/Inter-Light.woff2': 'e111a1e2ad914ccda9179b95e83fb10234dd52a1932e0b93c480476227983fd9',
  'src/assets/pre-golf-icon.svg': 'bbe0580eaaf3431b054a2149960e4f2af8a7101437ca3239009c89c1ec038754',
  'src/bluefinClientReview.css': '416f39d8bf5f815a8781cd260f3184d70625907852669d1955078e2266802ff8',
  'src/components/home/DownloadProgressOverlay.tsx': 'a6016373babce2ace9c32f51e9d6c28f23049005d1c16fd559935a8c7044c575',
  'src/components/home/HomeHeroVideo.tsx': '90d9d955c02aab6db3f592ca44a8b7d4dc0d30127a68894940dbe3ac8aec84aa',
  'src/components/status/BootSplash.tsx': '19852edee15109796a1eecf8a558f82c6a44a59c58fd684a83c7dcc817ade125',
  'src/components/status/DeviceStatusOverlay.tsx': '6a6acd605ec1b091aea2d13bef93576eeed67b0f3ecf956fe09277799d856a70',
  'src/components/ui/CardContent.tsx': 'f6d4a75dbf2ec2a841c7d6f08c18eeb1c89745d1511f5decef097075359a5b5e',
  'src/components/ui/DisplayVolumeControl.tsx': 'b1a0e0422dfcf0e525a157700727ea56820ece9e619b76ba6f480019ced1777d',
  'src/components/ui/Logo.tsx': '5e0ce49ea5a2d8e17083894771f853f0f1ad7c5fc799eab1a30d7b3de0625f74',
  'src/components/ui/PreGolfIcon.tsx': 'f8e5585cc46bb700ac293d1e76a70b192508664b8bea4ae4a51e91f54bebc3e0',
  'src/components/ui/SessionModal.tsx': 'd523af8c4d24960a4446078afad85aeb96733ae8416732a457685399f723da1e',
  'src/components/ui/VideoPlayingModal.tsx': '30b08ac9a41aea73499070fee84c83b97d07df8fede183d5700df2112590046a',
  'src/components/ui/index.ts': '02b6fb752832462a7ef537ca5b03c08a59709e20e88d9570f03c53b20689d87e',
  'src/config/experience.ts': 'eac96dc5ab5582d48b19bbd6480e7faf0f703947da8b35f74d5475cba0176a44',
  'src/contexts/RuntimeContext.tsx': 'ea444b7d50e3ff2a5a05e771930be69134906cacf0a398af1579456ab137cf2d',
  'src/hooks/useOfflineVideoSrc.ts': '8223f784bbe92e89325cfd6ab8825e3c8cf14f2afa5a94f2644ba3fe74d0a37f',
  'src/hooks/useTouchProgramGate.ts': 'ed1417eaa7867a830602ab1de88555b895e03b425f3d856404f3eaed50472129',
  'src/index.css': '8e7153350dcdd969a3c436902ade41ba4ef37786f313522e2d4cebf9395fa824',
  'src/lib/fullProgram.ts': '77cebd74ad65acff482b69c555ede1a9810d43b12fc7f5c99fcb206425180edc',
  'src/lib/phase1.ts': 'd71c6b95690e6ce6d6f9a48ea3d8043a0ef6e61cf7d5e4c9133bbe993605e95f',
  'src/lib/phase2.ts': '43f11cc81cc2d42df3b5070b052717110361e692cc9b60a67b63ac272e7e803b',
  'src/main.tsx': 'cc369eb8f159ca8da40e0a8c0fc34920a9fccfd215d45c7ee91adbe161cb4d14',
  'src/pages/Home.tsx': '61a2e1be777c5939f3d634d8f2b3494db33b247e860ad4f138a2b7fa52764767',
  'src/platform/bsMessagePort.ts': 'ee7c1c294f98aa7880c8902c1ae6fafd1d432fc0d8fd34013a109b1e2151b7f1',
  'src/platform/ledPlaybackFile.ts': 'cadcec20160c5a14f854500e8e8135aa4ff49b9963fd7369048fbc80e49a47fd',
  'src/platform/xcOutputBridge.ts': '2a5f8b63bbeff5f491680302446292b73b8b15ad6fb38ec7c20b90b52e8cff05',
  'src/platform/xtOutputBridge.ts': '55c8d312d1ae90087f5bfd5cc9cd529075a4311f17ff78405f7148be813f5ade',
  'src/services/assetPoolBootstrap.ts': 'ae7471d7faf4b2418777719f2f6ae2e07c6959295f3b6b9ce88fbdf6f0b360a1',
  'src/services/autorunCapabilities.ts': '8f48a37c8481d4fcb200dd653893e1755fb91ec6dbd942bfe11f5f3019b2015b',
  'src/services/autorunDiag.ts': 'd41ad236519bb8fa9d4d0dce7a1f9e13a20c53f930fdfdc88f1012d7969f69ca',
  'src/services/bridgeKeepalive.ts': '63b4c97c6669b37994ef1f1f78c213798c65a74d192100cf02edad8f7ae2edba',
  'src/services/deviceRemoteControl.ts': '1928edf745dce1b15d33386d48a0ecb1259e4e29572aeb8ab2afb5d835994438',
  'src/services/encryptedPlaybackInteropProbe.ts': '6923380d879ca0f009437db8e72589b2544f1f264a7c972a6924349a32d6b820',
  'src/services/heartbeat.ts': '9003a4e6cdc2c26acbb42ca9032d2ee1f81cc2e78e54bfc5c47f9b6a08c7a757',
  'src/services/index.ts': '45c7f06507fe653506fd1b56f3da9243df3f1d687efdea7d866eb3388d14dfe9',
  'src/services/manifest.ts': '0b758e2eb97363848628a3bc0cefae0f1e287737a29673bb2cbc1007376a6345',
  'src/services/media.ts': '2507089bc0f2737ecc8a51cb3b3f06644e7a36287c3ba8e2c2f553a29cf09ee5',
  'src/services/mediaAssetPool.ts': '0a3098ac001058fdf64642cd3d91640fc189bdb75cc2b808ea5b82a5f427d2ca',
  'src/services/mediaEncryption.ts': '2571ed275325231aa94a7a6e72fe0aabce5550c0b5e1882f871e8db27680c9d9',
  'src/services/mediaEvict.ts': '977f282b22b5338571cafebaf2340036794560533a333ad60b8c80b1690921ab',
  'src/services/mediaKeyInteropProbe.ts': '4424b4c2592d2179954dfefdfebf15d49f5e29ed59a270a61a09a4761b9fd217',
  'src/services/mediaRealize.ts': '7eed5925155ae48b01b70c54119d64cb004fef77f0f288f662ad5c40d382e67b',
  'src/services/otaAssetPool.ts': '2884abcbbfb1a28ff8880e260a79bf97d59bb32c2e274474465a753973405e74',
  'src/services/playbackManifestCache.ts': '1e4137d1747b2037501f97e11769e0bd508c26ee7053697a947e9c80ceb6efae',
  'src/services/playbackTelemetryApi.ts': '9f91b2bfc734d86d0a9505cc6e63ae0c10c234ac4846d5b53687979b92650c0f',
  'src/services/remoteCommandBridge.ts': 'ad5e138ec2269be085b603250868ef50a88dfe39d6d6c5ee80403c66dd8b27bb',
  'src/services/scheduleClock.ts': '291998fd5520e30a19c091b96416f97ade4a3701119120c28c4c798fff2b585a',
  'src/services/sdCacheBridge.ts': '8e56b49e04e1c99995619301cf7d6e8b3e07e263cd78bf1047e1d35e991cb1e2',
  'src/services/sync.ts': '24a09eebfc9067855aee2ad47d6002f562c17e3b55f699307cd39d5903b8a70d',
  'src/services/syncEngine.ts': '6e1807a2765460ef858b75dac4e6d673cfc9197e29d230e9de7aedfd3caeab89',
  'src/services/touchUiTelemetry.ts': 'b542d4bd2cf7b790170761503381a2e869849e3a6e7e7e490c9597fb67b4a3e3',
  'src/shared/types/api.ts': '8c93869bd8d37d97cfa926c48b9906c37dbe3577f492229549592fa196936957',
  'src/stores/runtimeStore.ts': '16f15bbab57bc1e050e142a606c1bc80f6580861e84ed2713610772d526c475d',
  'src/vite-env.d.ts': 'ea184458095a829e526b55a0ef403957f52bcab84d11856ae0eacb6fbc044cbf',
};
reviewedProbeHashesByVersion['1.5.82'] = currentScheduleRuntimeHashes;
reviewedProbeHashesByVersion['2.1.8'] = currentScheduleRuntimeHashes;
// 1.5.84 and 2.1.9 use the same runtime with LF-normalized pins, so a Windows
// CRLF checkout and the GitHub LF checkout produce the same gate result.
const reportingScheduleRuntimeHashes = {
  'brightsign/autorun.brs': '323703d4c8e89464619ad4eae6fa361ded629a2388bd7d7111cacd4c371f0d9d',
  'brightsign/encryption-test/perform6-encrypted-probe.p6enc': '63ecf15060f348f9d6dc5ebf391b6cdcd0a672a2b4233acb2d43597e6ceba7c7',
  'brightsign/led-idle.png': '8433cfdc17bd5b9c936ac0a6448a65be6c23433fcc51cc3f5d30deaa19bdfd59',
  'src/assets/Perform6-approved-chevron.png': '74c5a1f458ec4dcb23f360d4750f08c28706bdc02a0dbce3e81a367c0bd02d0e',
  'src/assets/Perform6-approved-clock.png': 'd2a78f15140935e020eeb40c07054c9554d0770f5d24f7881182b6f18ee9b277',
  'src/assets/Perform6-approved-logo.svg': '7b5fe0d1c25c96c808fe385f9192cb6b92a63404a12ad1581ed46da784a36ead',
  'src/assets/fonts/Inter-Light.woff2': 'e111a1e2ad914ccda9179b95e83fb10234dd52a1932e0b93c480476227983fd9',
  'src/assets/pre-golf-icon.svg': 'f5ca1c902649c23bef06b01665584c73b57fc11397fc24a130a797f25185a7c6',
  'src/bluefinClientReview.css': '9341d7b271ae18930955f4eeff28229262e2ab615ba3cc65d457a7190cd95a30',
  'src/components/home/DownloadProgressOverlay.tsx': 'f8dcb79c12ed3081a2605bb347939f752a9a0a04a2ee486c72be5220376b653e',
  'src/components/home/HomeHeroVideo.tsx': 'ba8d828bd1d559ae7fadceee4fede2689aade99bb8251723b5dd7b6a02e3ce9d',
  'src/components/pairing/PairingCodeDisplay.tsx': '39f92c727df811838091cd5e00760b9ce205914ea7719ccef4d8de36183300fc',
  'src/components/status/BootSplash.tsx': '9369110d2824ceba6ff5811b9d83b17345506a61656dd91ec2b28f49202d6486',
  'src/components/status/DeviceStatusOverlay.tsx': '7096f6239ee0b90c4c208062235fbe867a2fb2be44e74228dbf15d55a0ed4226',
  'src/components/ui/CardContent.tsx': 'e1b3e978d5ae5174ff5978509c4a76340e18734b254de011f79ccc120ed9174d',
  'src/components/ui/DisplayVolumeControl.tsx': '919a50f1d37eaee1f793753c35f5ea101cd6dd911f22900ea186cc7a4a69c12e',
  'src/components/ui/Logo.tsx': '83c929ca044a44ddb79582bc4c183b9769c5e33d62655f37d8c747037bcdcb91',
  'src/components/ui/PreGolfIcon.tsx': '53a046884bfc820fc793097b55ed53b53fbbfc2ec3e42b40c98879d012080ee1',
  'src/components/ui/SessionModal.tsx': 'dfdfd71d010ea3a546ff2127373b93c8bf979d78076ee002947fb3b640f60949',
  'src/components/ui/VideoPlayingModal.tsx': 'a48bfaf11ba48da54582f44281d27a8df4deb3641f33891648ff288a142a0a7e',
  'src/components/ui/index.ts': 'c69811f3753e15620a4899b917ee5a5c5bff24b207beca426324aba0993855b0',
  'src/config/experience.ts': '625c7cc75f3c3669f3f655c5e89f726d63a9c87a40615d79bec32335a6452b56',
  'src/contexts/RuntimeContext.tsx': 'aaa22ceabee57d49bc2c11abf63e12fb2c779e5c37f7b67f68b0c017b4a72001',
  'src/display-ui/DisplayVideoPlayer.tsx': 'f34122b354f21beed75b94973bded2a1f08cb55288de253a70959cf62ba6e098',
  'src/hooks/useOfflineVideoSrc.ts': '2f44334501802eac11ba4d74887367cc138d2d511fcb73c01f663330a795bcc7',
  'src/hooks/useTouchProgramGate.ts': '3d6e695979824c45e3ccfbc85615ac1f7111f70fe17d3d257b729301c9000107',
  'src/index.css': 'f8e094c7ba02248c832b56b3d76245eb6bd4cdfccc7f680c32c2b2029f94e2d9',
  'src/lib/fullProgram.ts': 'e692279b22e382401c5f2aae3f2440d429a5b5e5fbabe857ef994965b7c8a9f5',
  'src/lib/phase1.ts': 'be3327859f94a8d39ea9029289c0ed7668d0f99fa65b822703334e667ec4f76d',
  'src/lib/phase2.ts': '17f2fd56d8f13a4abc0e266f2fff1ec9dadbb4ec89e944b3dc2ce7c790970d43',
  'src/main.tsx': '670390daf92ac7222e83dfe85adccdc69f172451f8757673787e260a86399c95',
  'src/pages/Home.tsx': 'a679089630122d6689b5df3c12555777adc597fc366cc1b2478cc49e5634e938',
  'src/pages/Pairing.tsx': 'da0617d03fe2ccaa412e1a8a9f5fb9cc37f1a5c8767b4c974aea8f0da785871f',
  'src/pages/display/HD226Display.tsx': 'b7ea9f9d9a818d6a7b909934eda2205091076a26e19678a55114e76255a6c3dd',
  'src/platform/bsMessagePort.ts': 'f89c56c0df586b86e4f13fd1f00a8d88fd5fc625fdb9ecc9985ec336e029d44b',
  'src/platform/ledPlaybackFile.ts': '8db7b85287e3bc8503cfb64ac25c08f149863d2503d974d2320beca571f5a3e5',
  'src/platform/xcOutputBridge.ts': 'a4f6e78294c18d32cecc51106b6e09cfc8132a46f26c399c718c3b9413747f89',
  'src/platform/xtOutputBridge.ts': 'f907f8d298005c126215d77f8c99a0c270abba8289042245494eb96b72374013',
  'src/services/assetPoolBootstrap.ts': 'f0506e2936cbd95297876c1730a0d39368d0d12d34f6a77c96318719144f1b63',
  'src/services/autorunCapabilities.ts': '1b02ab696b1b49a0f94f0b6e2d4b1b465a6b5fc3d2105fbc7dd7b0905d39e998',
  'src/services/autorunDiag.ts': '54db79cc9f8c156a9042b1c0422f4024772f4319852a6b0f7cff89891d609a27',
  'src/services/bridgeKeepalive.ts': '75425ab1433feb1b0f3d74a2b5596ba18bf5974347c4fe33fce87f7520a6616c',
  'src/services/deviceRemoteControl.ts': 'e94df30c1564b8261cfe888d2972ab00707f0fc1d7b30592e6ab7205747b4b64',
  'src/services/encryptedPlaybackInteropProbe.ts': '679ef0a620995a04d8f6496ee774978a7640eb2c6b970e31b89059d2283dc655',
  'src/services/heartbeat.ts': '1a9c30ad7cdf1bc3f55d4b22f4fa0d0f3337fb860efd744f168ba945feda0c07',
  'src/services/index.ts': 'ad3297632172aec92d3e052528a3fa9da8ed53b79a91460be157573fc0c76bb9',
  'src/services/manifest.ts': 'c2c6f4e8ad12ddc6fabd2df7a3a86965d98495ff649ecd109a32f16278597460',
  'src/services/media.ts': 'da6b789642862eaa8e547f52da518544ad7acbbeac33b455258ad7143848630d',
  'src/services/mediaAssetPool.ts': '68f698e7a15554185a07b546e735491e850c2304be760081c693ad2baa6d66fe',
  'src/services/mediaEncryption.ts': '9b26a7a25a555c7edbb2b880d814da33a70a1e8feb49ce9b00b51fb6fa75d913',
  'src/services/mediaEvict.ts': '56fa4d4e59347989ff74c26d5c3e4cc33602e80b8daf2d802ca85f3074cd8788',
  'src/services/mediaKeyInteropProbe.ts': '197263f9db72f163798efd358df3969096861f6553416eabbf4cd94944fc86e5',
  'src/services/mediaRealize.ts': '0e6afe6c6be84e500e29ce9ef60145eb341d50419fc9a7c4347084ed93fd2dc2',
  'src/services/otaAssetPool.ts': '00d541c4c50c5b7549446eb7615fa5b9abfc0d25f518c575b33ade262a410834',
  'src/services/playbackManifestCache.ts': '7ddd968ff3443b7c8fa839466624e98d840d192414c66da92267fa28d22b9c12',
  'src/services/playbackTelemetryApi.ts': 'c10a09cd9a046c36b3cc3231eb1e57f3617b2c92526d0fd7e8df5f0501dff4c3',
  'src/services/remoteCommandBridge.ts': 'c774f1915d59842ae56fce9d7401899954548ad4126457b452f4c0017234e0c5',
  'src/services/scheduleClock.ts': 'cb0bc1b2062456d7b40aee1a00520d1b0b3481fda4dd63eb1722ddf7d4d733d2',
  'src/services/sdCacheBridge.ts': '0d0e23b582bca276a5f6e90153abd2879fff508a9d97dfa21a1f003250b2d854',
  'src/services/sync.ts': '2f1e8208b81bbe48575a5747b83d6f162c0b7d9830c7006319c1752cfcfe38b8',
  'src/services/syncEngine.ts': 'af161a5f75a79a97a73ff99dc2c4014f70ac17315780a971f9dff95acb5e9008',
  'src/services/touchProgramGate.ts': '25984bd5dba6098e415cc83d377450745fe21e73767625e6e9810eab89c86feb',
  'src/services/touchUiTelemetry.ts': '6588045cb20631e739348f6badd92460a3026c0afebea9538a3da6b39c096cb9',
  'src/simulator/hdClusterPairing.ts': '6f134f97c07b41aecc1994aef5b733f75ee656c640a0511af258c44f834894d7',
  'src/shared/types/api.ts': '712e7ad529f165f02bd6ffd02593a29b2a95483642db982fd49c4852fd633c6e',
  'src/stores/runtimeStore.ts': '860528e4a8bb4d297046a5f2f4f346f8c1dad4afca269dfba1b4f236ef40ebcb',
  'src/vite-env.d.ts': 'b535a38253b1cfa56573b0fd0a503e052d23ca2eec029ac4532c0404713769ab',
};
reviewedProbeHashesByVersion['1.5.85'] = reportingScheduleRuntimeHashes;
reviewedProbeHashesByVersion['2.1.10'] = reportingScheduleRuntimeHashes;
const syncProgressRuntimeHashes = {
  ...reportingScheduleRuntimeHashes,
  'src/services/mediaAssetPool.ts': 'f5354cb49cf058a8a5f46d91cbc06c8f3403e57832402778ccf50c8d423eebfa',
  'src/services/syncEngine.ts': '15aefe5a3a218285717931dd9ac97b61a627aa1bbf8a218e843ae9f3c9d6fd67',
};
// Historical: sync-progress only — must not accept later recovery source.
reviewedProbeHashesByVersion['1.5.86'] = syncProgressRuntimeHashes;
reviewedProbeHashesByVersion['2.1.11'] = syncProgressRuntimeHashes;
const syncCompletionRuntimeHashes = {
  ...syncProgressRuntimeHashes,
  'src/services/syncEngine.ts': '9c2e44e7f5fbc538472ab8d8ec53c192c3ae04d944ea6bc85e3172f56103967a',
};
// Historical: sync-completion only — must not accept later recovery source.
reviewedProbeHashesByVersion['1.5.87'] = syncCompletionRuntimeHashes;
reviewedProbeHashesByVersion['2.1.12'] = syncCompletionRuntimeHashes;
// Card recovery: blank SD needs admin Allow card recovery before token rotate.
const cardRecoveryRuntimeHashes = {
  ...syncCompletionRuntimeHashes,
  'src/contexts/RuntimeContext.tsx':
    '2f9b75a63f2c0f2d5a1fbdd9c176135e9139e9cdc7f8e846a3791733c1f09e3a',
  'src/pages/Pairing.tsx':
    'f53ffa6a25603879beec6c5c5d5ff8634831b02c8af8fa5d8112f35eb7c002ae',
  'src/services/credentials.ts':
    'f5f1f43f6f31c6217b07a09f72860f5306c1b9febb7aebb7961a359ce26cf3c0',
  'src/services/deviceAuthRevoke.ts':
    '34ceb7f8cb32c72476c8d4715f1d79d5ee04877b6c869e988ea930797571e33f',
  'src/services/registrationWatcher.ts':
    '1e94eaa00097aeca524358d716283cb20fa8a7b1e95894bb23277b1f5daa3baf',
};
reviewedProbeHashesByVersion['1.5.88'] = cardRecoveryRuntimeHashes;
reviewedProbeHashesByVersion['2.1.13'] = cardRecoveryRuntimeHashes;
reviewedProbeHashesByVersion['1.5.89'] = cardRecoveryRuntimeHashes;
reviewedProbeHashesByVersion['2.1.14'] = cardRecoveryRuntimeHashes;
// Offline HTML key restore, HDMI monitoring and approved boot/idle assets.
// Pin only this candidate's reviewed delta; previous versions keep their pins.
const offlineHtmlKeyRuntimeHashes = {
  ...cardRecoveryRuntimeHashes,
  'brightsign/autorun.brs': '0e3d45ad326fd3892a486733b58d8a63ca395f6a406296dc69da04974c05f705',
  'brightsign/led-idle.png': '476354225fe46faba25a5a1b66f0d99ae62f972a5cf0ef6bbeacb147e740b4b7',
  'src/components/home/HomeHeroVideo.tsx': '758dbefcd8035c57f365c3f5b411939c58775c2f6ce72e48888dd87ab252a79b',
  'src/display-ui/DisplayVideoPlayer.tsx': '321663646942c6368ea8ecb34a4016a61d6bd371aaf208e367902e28094ca618',
  'src/hooks/useHtmlPlaybackEncryption.ts': 'b848b489c6675fa377ee4c9bc77c9d9a127ac5dd92e7b22c8c14f62b5f16040a',
  'src/hooks/useOfflineVideoSrc.ts': '41cc852f44f857b42ae2b593a5b10a6e0c2db9fc45417eaa688279f4b30767c2',
  'src/hooks/useVideoPlaybackTelemetry.ts': '5b5500b3a91acc64371e136286891c51b3d14d069fef4aac9e5787a9c37cf521',
  'src/pages/display/HD226Display.tsx': 'd70b74058c891269be7c898f291666ed1f6575b2f839d910bacb95e6c3ea73ef',
  'src/services/deviceLogsApi.ts': '026bf9219a4fb3957b798acf27008753ae599bdd489b4093714be17dc18f6202',
  'src/services/hdKeyLog.ts': 'd95337713d1ba4b0ea1ce4e21bb9576a0a228b01691d14ac884f6cadf7f94b6d',
  'src/services/mediaEncryption.ts': '1e794d0ac3ff3b4fbb6be791e7ebf9fe1c5b829b3c084bcf8fe43cc3f60ba75b',
};
reviewedProbeHashesByVersion['1.5.90'] = offlineHtmlKeyRuntimeHashes;
reviewedProbeHashesByVersion['2.1.15'] = offlineHtmlKeyRuntimeHashes;
reviewedProbeHashesByVersion['1.5.91'] = offlineHtmlKeyRuntimeHashes;
reviewedProbeHashesByVersion['2.1.16'] = offlineHtmlKeyRuntimeHashes;
// HD226 cold-boot recovery: preserve the reviewed OTA/cache surface while
// adding a local BrightScript registry fallback and store acknowledgement.
const hdKeyBridgeRuntimeHashes = {
  ...offlineHtmlKeyRuntimeHashes,
  'brightsign/autorun.brs': 'afe5c1d42b501da61c0a9c293c6b51135444de3fb8166f6c37f9b053e49d8711',
  'src/hooks/useHtmlPlaybackEncryption.ts': '4b526295805e6eb4ae50bebb240b17a03c39847e524176bc89c817bd38f88187',
  'src/services/mediaEncryption.ts': '9c7262d0f94f114fa5841f32f8028d77a2c4554eb44fdc97e96e7faa79a39175',
};
// Playable-cache / single-flight sync: pin the current reviewed runtime for
// the 1.5.92 / 2.1.17 candidates without changing encryption or OTA surfaces.
const playableCacheRuntimeHashes = {
  ...hdKeyBridgeRuntimeHashes,
  'src/contexts/RuntimeContext.tsx':
    'f688b09386b6cd48ee3542de411d7642ff0f135d38672805d88a29c09a954f41',
  'src/services/media.ts':
    '995fae42bca32581921b55ca93ea0ba4ccd1aa4bb02830b345db7cf26f610de1',
  'src/services/mediaAssetPool.ts':
    'e746cedbb66c3e970d51ae1c930144324da71dcdcdf50b4ac1dbd9beb4639623',
  'src/services/mediaRealize.ts':
    '3ead2db12e41a1b4c499ec6aa7ae9cb4a7e9373a82fb456b58586d715df09ae1',
  'src/services/sdCacheBridge.ts':
    'e0a762ebce2b1f3cdaa80d49c2d64f34a0633a4dbe072a946c85388a044646bd',
  'src/services/syncEngine.ts':
    '4c69a6dcd6cddc29856e78bbd8b6d2f22d6c5216e7a75dbec2f43432b81be0fd',
  'src/shared/types/api.ts':
    'e484687ca4ac3cf9c6065f2678820f83e056f0a60e4cfc43a62681bbae6124b2',
};
reviewedProbeHashesByVersion['1.5.92'] = playableCacheRuntimeHashes;
reviewedProbeHashesByVersion['2.1.17'] = playableCacheRuntimeHashes;
// The HD226 1.2.12 handoff changes these shared sources. Keep the pins for
// previously published XT packages and validate new builds under new versions.
const legacyKeyCasingRuntimeHashes = {
  ...playableCacheRuntimeHashes,
  'brightsign/autorun.brs': 'eca517a2592290e9a0e65b27f282a902a13072575437ed24718ff73f04b2f2b1',
  'src/hooks/useHtmlPlaybackEncryption.ts': 'ee207c794eb34a8dcf3f0ccc46de7ef35a2d369bfc8ba0e3021533334ce2fd0e',
  'src/services/mediaEncryption.ts': '49451b2f562a51125a787ec7f3a7d4fbc386e5e938cde18c19a1cdebbf9bee5a',
};
reviewedProbeHashesByVersion['1.5.93'] = legacyKeyCasingRuntimeHashes;
reviewedProbeHashesByVersion['2.1.18'] = legacyKeyCasingRuntimeHashes;
// Offline coverage enforcement and program readiness in the shared runtime.
const offlineCoverageRuntimeHashes = {
  ...legacyKeyCasingRuntimeHashes,
  'brightsign/autorun.brs': 'a4e719d6b4f7cf3a4deafe904f9f18db6cd696d039df74fe9dbb26b9b8a10155',
  'src/App.tsx': '2953cdc7dc239a1a4befa01e4cb8c83cd2dec5b6f17ea7effa7d9e83092096e9',
  'src/components/home/DownloadProgressOverlay.tsx': 'b7b2518af0bea905d88912eb7f826f10be3ebebebd28b20e641c3f84b780e7a5',
  'src/components/status/DeviceStatusOverlay.tsx': 'e1678eb98c7d22501911d05d1feb36b320519ad0de26277d50f75e05a3143351',
  'src/contexts/RuntimeContext.tsx': 'ab452f9f180625e3e681b9fd7cc6b690c327fb6436f6f54bee385f3d64e456ad',
  'src/pages/Home.tsx': 'f0ea3f6254c3e5fef44eb3c164aa54f143ce14a6ee1ca4c4c716c5f587175fc6',
  'src/pages/display/HD226Display.tsx': '31c074f0a8bb0a68589fd466327cbbcaac20714bf7054939dddb69e60b99b47e',
  'src/platform/ledPlaybackFile.ts': 'f0506d28fcfddc94ef5adb11c3aabcca69eee18f46462614aa7584baeea8bafc',
  'src/platform/xtOutputBridge.ts': '50b7a4e0b9a95cc4748d118dee36b90dce22e1ca6934b28fd959d1baac31f38a',
  'src/services/manifest.ts': 'faf79ef40def3ca454c5b946bc9b7a30d2bf5eebff3a44cccb0babc4af4eaff7',
  'src/services/playbackManifestCache.ts': 'd120c0eb3cafa217d8387fdc561d6e0146a46001e5be83875592c3c19a4c5c54',
  'src/services/sdCacheBridge.ts': 'b878d3acf996d184bac219405df4b3db140a93d187c75c2451ed4ad4d84a0061',
  'src/services/sync.ts': '1cbfba8a2cd9c430edd807ce9d8bed4140d9e28dd703d4ec74cae23337ebcc1f',
  'src/services/syncEngine.ts': '16e940aa916684f22b832a7d4762111d4d9276f060c38ab32b17568f12b98000',
  'src/services/touchProgramGate.ts': '3fe817724645e242f706cb60d4d26a6e4f7903f3a94d7b894d8d3a7a54816e33',
  'src/stores/runtimeStore.ts': '50f755244ddcca1047e46eee51c4ebb46f1f5d79c939ee3c811e0427eff54b1f',
  'src/services/media.ts': 'c461065276b3ee7ded1f2c0295f8c96f1d3e505ebe88ade02d6b1d750d64df3c',
  'src/services/mediaAssetPool.ts': 'e33b02711f09b5e97a7c00de50ec12cb6559c6d4f3e8e9b60fa659434a0179d5',
};
reviewedProbeHashesByVersion['1.5.94'] = offlineCoverageRuntimeHashes;
reviewedProbeHashesByVersion['2.1.19'] = offlineCoverageRuntimeHashes;
const reviewedProbeHashes = reviewedProbeHashesByVersion[version];
const offlineHtmlKeyRelease = reviewedProbeHashes === offlineHtmlKeyRuntimeHashes ||
  reviewedProbeHashes === hdKeyBridgeRuntimeHashes ||
  reviewedProbeHashes === playableCacheRuntimeHashes ||
  reviewedProbeHashes === legacyKeyCasingRuntimeHashes ||
  reviewedProbeHashes === offlineCoverageRuntimeHashes;
const dormantProbe = reviewedProbeHashes != null;
const allowedRuntimeDelta = new Set(dormantProbe ? Object.keys(reviewedProbeHashes) : [
  'src/services/assetPoolBootstrap.ts',
  'src/services/mediaAssetPool.ts',
]);
const canonicalSourceHash = offlineHtmlKeyRelease || version === '1.5.84' || version === '1.5.85' || version === '1.5.86' || version === '1.5.87' || version === '1.5.88' || version === '1.5.89' || version === '2.1.9' || version === '2.1.10' || version === '2.1.11' || version === '2.1.12' || version === '2.1.13' || version === '2.1.14';
function sourceDigest(file) {
  const body = fs.readFileSync(path.join(root, file));
  if (!canonicalSourceHash || /\.(png|woff2|p6enc|jpg|jpeg|gif|webp|mp4|zip)$/i.test(file)) {
    return sha256(body);
  }
  return sha256(Buffer.from(body.toString('utf8').replace(/\r\n/g, '\n'), 'utf8'));
}
if (dormantProbe) {
  for (const [file, expected] of Object.entries(reviewedProbeHashes)) {
    if (sourceDigest(file) !== expected) fail(`unreviewed dormant source: ${file}`);
  }
  if (!offlineHtmlKeyRelease && version !== '1.5.47' && version !== '1.5.48' && version !== '1.5.49' && version !== '1.5.50' && version !== '1.5.51' && version !== '1.5.52' && version !== '1.5.53' && version !== '1.5.54' && version !== '1.5.55' && version !== '1.5.59' && version !== '1.5.61' && version !== '1.5.62' && version !== '1.5.63' && version !== '1.5.64' && version !== '1.5.68' && version !== '1.5.70' && version !== '1.5.71' && version !== '1.5.72' && version !== '1.5.73' && version !== '1.5.74' && version !== '1.5.76' && version !== '1.5.77' && version !== '1.5.78' && version !== '1.5.79' && version !== '1.5.80' && version !== '1.5.81' && version !== '1.5.82' && version !== '1.5.83' && version !== '1.5.84' && version !== '1.5.85' && version !== '2.1.3' && version !== '2.1.4' && version !== '2.1.5' && version !== '2.1.6' && version !== '2.1.7' && version !== '2.1.8' && version !== '2.1.9' && version !== '2.1.10' && version !== '1.5.86' && version !== '2.1.11' && version !== '1.5.87' && version !== '1.5.88' && version !== '1.5.89' && version !== '2.1.12' && version !== '2.1.13' && version !== '2.1.14') {
    execFileSync(
      process.execPath,
      ['--test', 'scripts/encryption-lab/dormant-integration.test.mjs'],
      { cwd: root, stdio: 'inherit' },
    );
  }
  if (version === '1.5.38') execFileSync(process.execPath, ['--test', 'scripts/encryption-lab/bridge-diagnostic.test.mjs'], { cwd: root, stdio: 'inherit' });
  if (version === '1.5.39' || version === '1.5.40' || version === '1.5.41' || version === '1.5.42' || version === '1.5.43') execFileSync(process.execPath, ['--test', 'scripts/encryption-lab/bridge-diagnostic.test.mjs', 'scripts/encryption-lab/bridge-observability.test.mjs'], { cwd: root, stdio: 'inherit' });
  if (version === '1.5.41') execFileSync(process.execPath, ['--test', 'scripts/encryption-lab/widget-port-binding.test.mjs'], { cwd: root, stdio: 'inherit' });
  if (version === '1.5.42') execFileSync(process.execPath, ['--test', 'scripts/encryption-lab/widget-port-binding.test.mjs', 'scripts/encryption-lab/rohtml-contract-audit.test.mjs'], { cwd: root, stdio: 'inherit' });
  if (version === '1.5.43') execFileSync(process.execPath, ['--test', 'scripts/encryption-lab/widget-port-binding.test.mjs', 'scripts/encryption-lab/rohtml-contract-audit.test.mjs'], { cwd: root, stdio: 'inherit' });
  if (version === '1.5.44') execFileSync(process.execPath, ['--test', 'scripts/encryption-lab/bridge-diagnostic.test.mjs', 'scripts/encryption-lab/bridge-observability.test.mjs', 'scripts/encryption-lab/widget-port-binding.test.mjs', 'scripts/encryption-lab/rohtml-contract-audit.test.mjs', 'scripts/encryption-lab/key-interop-candidate.test.mjs'], { cwd: root, stdio: 'inherit' });
  if (version === '1.5.44') execFileSync(process.execPath, ['--test', 'scripts/encryption-lab/ota-replacement.test.mjs'], { cwd: root, stdio: 'inherit' });
  if (version === '1.5.45') execFileSync(process.execPath, ['--test',
    'scripts/encryption-lab/bridge-diagnostic.test.mjs',
    'scripts/encryption-lab/bridge-observability.test.mjs',
    'scripts/encryption-lab/widget-port-binding.test.mjs',
    'scripts/encryption-lab/rohtml-contract-audit.test.mjs',
    'scripts/encryption-lab/key-interop-candidate.test.mjs',
    'scripts/encryption-lab/encrypted-playback-candidate.test.mjs',
    'scripts/encryption-lab/ota-replacement.test.mjs',
  ], { cwd: root, stdio: 'inherit' });
  if (version === '1.5.46') execFileSync(process.execPath, ['--test',
    'scripts/encryption-lab/bridge-diagnostic.test.mjs',
    'scripts/encryption-lab/bridge-observability.test.mjs',
    'scripts/encryption-lab/widget-port-binding.test.mjs',
    'scripts/encryption-lab/rohtml-contract-audit.test.mjs',
    'scripts/encryption-lab/key-interop-candidate.test.mjs',
    'scripts/encryption-lab/encrypted-playback-candidate.test.mjs',
    'scripts/encryption-lab/ota-replacement.test.mjs',
  ], { cwd: root, stdio: 'inherit' });
  if (version === '1.5.51') execFileSync(process.execPath, ['--test',
    'scripts/encryption-lab/bridge-diagnostic.test.mjs',
    'scripts/encryption-lab/bridge-observability.test.mjs',
    'scripts/encryption-lab/widget-port-binding.test.mjs',
    'scripts/encryption-lab/rohtml-contract-audit.test.mjs',
    'scripts/encryption-lab/encrypted-playback-candidate.test.mjs',
    'scripts/encryption-lab/ota-replacement.test.mjs',
  ], { cwd: root, stdio: 'inherit' });
  if (offlineHtmlKeyRelease || version === '1.5.52' || version === '1.5.53' || version === '1.5.54' || version === '1.5.55' || version === '1.5.59' || version === '1.5.61' || version === '1.5.62' || version === '1.5.63' || version === '1.5.64' || version === '1.5.68' || version === '1.5.70' || version === '1.5.71' || version === '1.5.72' || version === '1.5.73' || version === '1.5.74' || version === '1.5.76' || version === '1.5.77' || version === '1.5.78' || version === '1.5.79' || version === '1.5.80' || version === '1.5.81' || version === '1.5.82' || version === '1.5.83' || version === '2.1.3' || version === '2.1.4' || version === '2.1.5' || version === '2.1.6' || version === '2.1.7' || version === '2.1.8' || version === '1.5.84' || version === '1.5.85' || version === '1.5.86' || version === '2.1.9' || version === '2.1.10' || version === '2.1.11' || version === '1.5.87' || version === '1.5.88' || version === '1.5.89' || version === '2.1.12' || version === '2.1.13' || version === '2.1.14') execFileSync(process.execPath, ['--test',
    'scripts/encryption-lab/bridge-diagnostic.test.mjs',
    'scripts/encryption-lab/bridge-observability.test.mjs',
    'scripts/encryption-lab/widget-port-binding.test.mjs',
    'scripts/encryption-lab/rohtml-contract-audit.test.mjs',
    'scripts/encryption-lab/production-media-encryption.test.mjs',
    'scripts/encryption-lab/encrypted-representation-routing.test.mjs',
    'scripts/encryption-lab/media-sync-command-dedupe.test.mjs',
    'scripts/encryption-lab/ota-replacement.test.mjs',
  ], { cwd: root, stdio: 'inherit' });
  if (version === '1.5.47' || version === '1.5.48' || version === '1.5.49' || version === '1.5.50') execFileSync(
    process.execPath,
    ['--test', 'scripts/encryption-lab/production-media-encryption.test.mjs'],
    { cwd: root, stdio: 'inherit' },
  );
}
const trackedRuntime = git(['diff', '--name-only', safeBaseline, '--'])
  .trim().split(/\r?\n/).filter(Boolean);
const untrackedRuntime = git(['ls-files', '--others', '--exclude-standard', '--', 'src', 'brightsign'])
  .trim().split(/\r?\n/).filter(Boolean);
const historicalLabOnly = new Set([
  'brightsign/encryption-test/perform6-encrypted-probe.p6enc',
  'src/services/encryptedPlaybackInteropProbe.ts',
  'src/services/mediaKeyInteropProbe.ts',
]);
const changedRuntime = [...new Set([...trackedRuntime, ...untrackedRuntime])]
  .filter((file) => file.startsWith('src/') || file.startsWith('brightsign/'))
  .filter((file) => !(
    (version === '1.5.47' || version === '1.5.48' || version === '1.5.49' || version === '1.5.50') && historicalLabOnly.has(file)
  ))
  .filter((file) => !(version === '1.5.51' && file === 'src/services/mediaKeyInteropProbe.ts'));
for (const file of changedRuntime) {
  if (!allowedRuntimeDelta.has(file)) {
    fail(`unreviewed runtime delta relative to 1.5.23: ${file}`);
  }
}
for (const required of allowedRuntimeDelta) {
  if (!changedRuntime.includes(required)) fail(`expected reviewed runtime delta missing: ${required}`);
}

const sourceAutorun = fs.readFileSync(path.join(root, 'brightsign', 'autorun.brs'));
const baselineAutorun = git(['show', `${safeBaseline}:brightsign/autorun.brs`], {
  encoding: 'buffer',
});
if (!dormantProbe && !sourceAutorun.equals(baselineAutorun)) {
  fail('autorun.brs is not byte-identical to the field-proven 1.5.23 baseline');
}

const unresolved = unresolvedBrightScriptCalls(sourceAutorun.toString('utf8'));
if (unresolved.length) fail(`unresolved BrightScript call(s): ${unresolved.join(', ')}`);

// Prove the checker catches the real 1.5.33 outage rather than merely passing
// the current candidate. JsonEscape was called but never defined there.
const failedAutorun = fs.readFileSync(
  path.join(root, 'scripts', 'fixtures', 'autorun-1.5.33-undefined-jsonescape.brs'),
  'utf8',
);
const failedUnresolved = unresolvedBrightScriptCalls(failedAutorun);
if (!failedUnresolved.some((name) => name.toLowerCase() === 'jsonescape')) {
  fail('1.5.33 regression fixture did not detect unresolved JsonEscape');
}

const expectedFiles = new Set([
  'README-SD.txt',
  'assets/Inter-Bold-Sckx8rpT.woff2',
  ...(offlineHtmlKeyRelease || version === '1.5.72' || version === '1.5.73' || version === '1.5.74' || version === '1.5.76' || version === '1.5.77' || version === '1.5.78' || version === '1.5.79' || version === '1.5.80' || version === '1.5.81' || version === '1.5.82' || version === '1.5.83' || version === '2.1.3' || version === '2.1.4' || version === '2.1.5' || version === '2.1.6' || version === '2.1.7' || version === '2.1.8' || version === '1.5.84' || version === '1.5.85' || version === '1.5.86' || version === '2.1.9' || version === '2.1.10' || version === '2.1.11' || version === '1.5.87' || version === '1.5.88' || version === '1.5.89' || version === '2.1.12' || version === '2.1.13' || version === '2.1.14' ? ['assets/Inter-Light-14LG-y7V.woff2'] : []),
  'assets/Inter-Medium-D2bGa7uu.woff2',
  'assets/Inter-Regular-BOOGhInR.woff2',
  'assets/Inter-SemiBold-D273HNI0.woff2',
  ...(offlineHtmlKeyRelease || version === '1.5.82' || version === '1.5.83' || version === '1.5.84' || version === '1.5.85' || version === '1.5.86' || version === '2.1.6' || version === '2.1.7' || version === '2.1.8' || version === '2.1.9' || version === '2.1.10' || version === '2.1.11' || version === '1.5.87' || version === '1.5.88' || version === '1.5.89' || version === '2.1.12' || version === '2.1.13' || version === '2.1.14' ? [] : ['assets/Perform_6_trademark-ClFD9aGP.png']),
  ...(offlineHtmlKeyRelease || version === '1.5.72' || version === '1.5.73' || version === '1.5.74' || version === '1.5.76' || version === '1.5.77' || version === '1.5.78' || version === '1.5.79' || version === '1.5.80' || version === '1.5.81' || version === '1.5.82' || version === '1.5.83' || version === '2.1.3' || version === '2.1.4' || version === '2.1.5' || version === '2.1.6' || version === '2.1.7' || version === '2.1.8' || version === '1.5.84' || version === '1.5.85' || version === '1.5.86' || version === '2.1.9' || version === '2.1.10' || version === '2.1.11' || version === '1.5.87' || version === '1.5.88' || version === '1.5.89' || version === '2.1.12' || version === '2.1.13' || version === '2.1.14' ? [
    'assets/Perform6-approved-chevron-B3fE6BGP.png',
    'assets/Perform6-approved-clock-CEGklWTx.png',
    version === '1.5.82' || version === '2.1.8'
      ? 'assets/Perform6-approved-logo-CTiBQMFD.svg'
      : offlineHtmlKeyRelease || version === '1.5.81' || version === '1.5.83' || version === '1.5.84' || version === '1.5.85' || version === '1.5.86' || version === '2.1.3' || version === '2.1.4' || version === '2.1.5' || version === '2.1.6' || version === '2.1.7' || version === '2.1.9' || version === '2.1.10' || version === '2.1.11' || version === '1.5.87' || version === '1.5.88' || version === '1.5.89' || version === '2.1.12' || version === '2.1.13' || version === '2.1.14'
      ? 'assets/Perform6-approved-logo-Cnk2bSRp.svg'
      : 'assets/Perform6-approved-logo-NZjhE405.svg',
  ] : []),
  ...(version === '1.5.82' || version === '2.1.8'
    ? ['assets/pre-golf-icon-BvdIvTc0.svg']
    : offlineHtmlKeyRelease || version === '1.5.81' || version === '1.5.83' || version === '1.5.84' || version === '1.5.85' || version === '1.5.86' || version === '2.1.3' || version === '2.1.4' || version === '2.1.5' || version === '2.1.6' || version === '2.1.7' || version === '2.1.9' || version === '2.1.10' || version === '2.1.11' || version === '1.5.87' || version === '1.5.88' || version === '1.5.89' || version === '2.1.12' || version === '2.1.13' || version === '2.1.14'
      ? ['assets/pre-golf-icon-CYdrIKvT.svg']
      : []),
  'assets/app.js',
  'assets/style.css',
  'autorun.brs',
  'index.html',
  ...(offlineHtmlKeyRelease || version === '1.5.82' || version === '1.5.83' || version === '1.5.84' || version === '1.5.85' || version === '1.5.86' || version === '2.1.6' || version === '2.1.7' || version === '2.1.8' || version === '2.1.9' || version === '2.1.10' || version === '2.1.11' || version === '1.5.87' || version === '1.5.88' || version === '1.5.89' || version === '2.1.12' || version === '2.1.13' || version === '2.1.14' ? ['images/perform6-approved-logo.svg'] : []),
  'led-idle.png',
  'perform6-display.txt',
  'perform6-ops.emergency.json',
  'perform6-ops.json',
  'perform6-profile.txt',
  'perform6-release.json',
]);
if (version === '1.5.45' || version === '1.5.46' || version === '1.5.51') {
  expectedFiles.add('perform6-encryption-test/perform6-encrypted-probe.p6enc');
}
const folderFiles = listFiles(packageFolder);
for (const file of folderFiles) {
  if (!expectedFiles.has(file)) fail(`unexpected packaged file: ${file}`);
}
for (const file of expectedFiles) {
  if (!folderFiles.includes(file)) fail(`required packaged file missing: ${file}`);
}

const packageAutorun = fs.readFileSync(path.join(packageFolder, 'autorun.brs'));
if (!packageAutorun.equals(dormantProbe ? sourceAutorun : baselineAutorun)) {
  fail('packaged autorun differs from field-proven 1.5.23');
}
if (offlineHtmlKeyRelease &&
    sha256(fs.readFileSync(path.join(packageFolder, 'led-idle.png'))) !==
      reviewedProbeHashes['brightsign/led-idle.png']) {
  fail('packaged LED idle image differs from the reviewed image');
}

const manifest = JSON.parse(
  fs.readFileSync(path.join(packageFolder, 'perform6-release.json'), 'utf8'),
);
if (manifest.profile !== 'XT2145' || manifest.version !== version) {
  fail(`manifest identity mismatch: ${manifest.profile ?? '?'} ${manifest.version ?? '?'}`);
}
const expectedEdition = version === '1.5.81' || version === '1.5.82' || version === '1.5.84' || version === '1.5.85' || version === '1.5.86' || version === '1.5.87' || version === '1.5.88' || version === '1.5.89' || version === '1.5.90' || version === '1.5.91' || version === '1.5.92' || version === '1.5.93' || version === '1.5.94'
  ? 'fitness'
  : version === '2.1.3' || version === '2.1.4' || version === '2.1.5' || version === '2.1.8' || version === '2.1.9' || version === '2.1.10' || version === '2.1.11' || version === '2.1.12' || version === '2.1.13' || version === '2.1.14' || version === '2.1.15' || version === '2.1.16' || version === '2.1.17' || version === '2.1.18' || version === '2.1.19'
    ? 'golf'
    : null;
if (expectedEdition && manifest.edition !== expectedEdition) {
  fail(`manifest edition mismatch: expected ${expectedEdition}, received ${manifest.edition ?? '?'}`);
}
if (manifest.storageEncryption?.enabled !== false) {
  fail('storage encryption must remain disabled for the clean-card pool test');
}
if (fs.readFileSync(path.join(packageFolder, 'perform6-profile.txt'), 'utf8').trim() !== 'XT2145') {
  fail('packaged hardware profile is not XT2145');
}

for (const [file, banned] of [
  ['autorun.brs', ['encryptstorage', 'formatstorage', 'formatfilesystem', 'jsonescape']],
  ['assets/app.js', ['encryptstorage', 'perform6-sd-encryption']],
]) {
  const body = fs.readFileSync(path.join(packageFolder, file), 'utf8').toLowerCase();
  for (const needle of banned) {
    if (body.includes(needle)) fail(`forbidden ${needle} present in packaged ${file}`);
  }
}

const ops = JSON.parse(fs.readFileSync(path.join(packageFolder, 'perform6-ops.json'), 'utf8'));
for (const unsafeFlag of ['clearCacheOnBoot', 'syncOnBoot', 'rebootAfterCacheClear']) {
  if (ops[unsafeFlag] === true) fail(`unsafe default operation enabled: ${unsafeFlag}`);
}
if (ops.pauseOta !== true) fail('pauseOta must default true so installation remains admin-triggered');

const zipRoot = `${path.basename(packageFolder)}/`;

function listZipEntries(zipFile) {
  try {
    return execFileSync('unzip', ['-Z1', zipFile], { encoding: 'utf8' });
  } catch {
    // Windows / environments without Info-ZIP: bsdtar lists ZIP the same way.
    return execFileSync('tar', ['-tf', zipFile], { encoding: 'utf8' });
  }
}

function readZipEntry(zipFile, entryPath) {
  try {
    return execFileSync('unzip', ['-p', zipFile, entryPath]);
  } catch {
    return execFileSync('tar', ['-xOf', zipFile, entryPath]);
  }
}

for (const storedName of listZipEntryNames(zipPath)) {
  if (storedName.includes('\\')) fail(`ZIP entry uses a Windows path separator: ${storedName}`);
}
const zipEntries = listZipEntries(zipPath)
  .trim()
  .split(/\r?\n/)
  .filter((entry) => entry && !entry.endsWith('/'));
const normalizedZipFiles = zipEntries.map((entry) => {
  if (!entry.startsWith(zipRoot)) fail(`ZIP entry escapes expected package root: ${entry}`);
  const rel = entry.slice(zipRoot.length);
  if (!rel || rel.startsWith('/') || rel.split('/').includes('..')) {
    fail(`unsafe ZIP path: ${entry}`);
  }
  return rel;
});
if (new Set(normalizedZipFiles).size !== normalizedZipFiles.length) {
  fail('ZIP contains duplicate file entries');
}
if (normalizedZipFiles.length !== folderFiles.length) fail('ZIP/folder file count mismatch');
for (const rel of folderFiles) {
  if (!normalizedZipFiles.includes(rel)) fail(`ZIP missing folder file: ${rel}`);
  const zipped = readZipEntry(zipPath, `${zipRoot}${rel}`);
  const local = fs.readFileSync(path.join(packageFolder, rel));
  if (sha256(zipped) !== sha256(local)) fail(`ZIP content mismatch: ${rel}`);
}

console.log('[xt-ota-safety] PASS: packaged ZIP exactly matches the inspected folder');
console.log(dormantProbe
  ? '[xt-ota-safety] PASS: exact reviewed version-scoped candidate; all runtime deltas hash-pinned'
  : '[xt-ota-safety] PASS: autorun is byte-identical to field-proven 1.5.23');
console.log('[xt-ota-safety] PASS: unresolved BrightScript calls = 0');
console.log('[xt-ota-safety] PASS: historical 1.5.33 JsonEscape failure is detected');
console.log('[xt-ota-safety] PASS: full-card encryption, formatting, cache wipe, sync-on-boot and auto-OTA are disabled');
console.log(`[xt-ota-safety] candidate sha256=${sha256(fs.readFileSync(zipPath))}`);
