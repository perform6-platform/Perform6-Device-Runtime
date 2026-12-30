import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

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
