import test from 'node:test';
import assert from 'node:assert/strict';
import { playbackTimeline } from '../web/timeline.mjs';

test('unlinked playback is unchanged, including paired replays at a later tick', () => {
  const t = playbackTimeline(250, 77);
  assert.equal(t.end, 19250);
  assert.equal(t.last, 77);
  assert.deepEqual(t.position(99), { cursor: 77, frame: 77, elapsed: 19250, videoMs: null });
  assert.equal(t.position(-2).frame, 0);
  assert.equal(t.runningTick(249.99), 0);
  assert.equal(t.runningTick(250), 1);
});

test('the recording keeps its own fractional end after a shorter simulation', () => {
  const t = playbackTimeline(250, 84, { start: 48000, duration: 27333, available: 230000 });
  assert.equal(t.fromVideo(59000), 44);
  assert.equal(t.fromVideo(83100), 0);
  assert.equal(t.fromVideo(47999), 0);
  assert.equal(t.position(44).videoMs, 59000);
  assert.equal(t.last, 110);
  assert.equal(t.runningTick(27332), 109);
  assert.equal(t.runningTick(27333), 110);
  assert.deepEqual(t.position(110), { cursor: 110, frame: 84, elapsed: 27333, videoMs: 75333 });
  assert.equal(t.position(109).videoMs, 75250);
});

test('a shorter recording freezes and does not show unrelated footage', () => {
  const t = playbackTimeline(250, 88, { start: 56000, duration: 12120, available: 99999 });
  assert.equal(t.position(48).videoMs, 68000);
  assert.equal(t.position(49).videoMs, 68120);
  assert.equal(t.position(80).frame, 80);
  assert.equal(t.position(88).videoMs, 68120);
  assert.equal(t.last, 88);
  const cropped = playbackTimeline(250, 10, { start: 9230, duration: 8340, available: 750 });
  assert.equal(cropped.position(9).videoMs, 9980);
  const unknown = playbackTimeline(250, 12, { start: 30000, duration: null, available: 160000 });
  assert.equal(unknown.last, 12);
  assert.equal(unknown.position(20).videoMs, 33000);
});
