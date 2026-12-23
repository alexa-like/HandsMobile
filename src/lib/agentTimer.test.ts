import test from 'node:test';
import assert from 'node:assert/strict';
import { formatElapsedTime, getRunningStatusLabel } from './agentTimer';

test('formatElapsedTime formats sub-minute durations with tenth-second precision', () => {
  assert.equal(formatElapsedTime(0), '0.0s');
  assert.equal(formatElapsedTime(-150), '0.0s');
  assert.equal(formatElapsedTime(Number.NaN), '0.0s');
  assert.equal(formatElapsedTime(450), '0.4s');
  assert.equal(formatElapsedTime(4290), '4.2s');
  assert.equal(formatElapsedTime(59999), '59.9s');
});

test('formatElapsedTime transitions cleanly to minutes and hours', () => {
  assert.equal(formatElapsedTime(60000), '1m 00s');
  assert.equal(formatElapsedTime(65400), '1m 05s');
  assert.equal(formatElapsedTime(3600000), '1h 00m');
  assert.equal(formatElapsedTime(3725000), '1h 02m');
});

test('getRunningStatusLabel reflects active tool steps and falls back cleanly', () => {
  assert.equal(getRunningStatusLabel([]), 'Working on your workspace...');
  assert.equal(
    getRunningStatusLabel([
      { id: '1', name: 'list_files', args: {}, status: 'done' },
      { id: '2', name: 'build_project', args: {}, status: 'running' },
    ]),
    'Building project...'
  );
  assert.equal(
    getRunningStatusLabel([
      { id: '1', name: 'inspect_browser', args: {}, status: 'done' },
    ]),
    'Working on your workspace...'
  );
});
