import test from 'node:test';
import assert from 'node:assert/strict';
import { traceRoster, traceSamples, savedTraceFrames, slotIncreases } from '../web/trace.mjs';

const team = [
  { actor: 0, side: 'board', star: 1 },
  { actor: 1, side: 'board', star: 1 },
  { actor: 2, side: 'board', star: 2 },
  { actor: 3, side: 'opponent', star: 1 },
];
const shown = team.map(({ side, star }) => ({ side, star, fill: 0.87155 }));
const bounds = { stage: '2-5', start: 10667, end: 13667 };
const show = (t, bars = shown, stage = bounds.stage) => ({ time: bounds.start + t, bars, stage });
const points = (frames) => traceSamples(team, frames, bounds).map((x) => x.point);

test('only a unique side and star can be attributed even after an ally disappears', () => {
  assert.deepEqual(
    traceRoster(team).map((u) => u.actor),
    [2, 3]
  );
  assert.deepEqual(points([show(0), show(1000, shown.slice(1))]), [
    { actor: 2, at_ms: 0, percent: 87.2 },
    { actor: 2, at_ms: 1000, percent: 87.2 },
    { actor: 3, at_ms: 0, percent: 87.2 },
    { actor: 3, at_ms: 1000, percent: 87.2 },
  ]);
});

test('hidden, duplicate, invalid and unrelated readings are never filled in', () => {
  const frames = [
    show(-1000),
    show(333),
    show(0, shown, '2-6'),
    show(0, []),
    show(1000, [shown[3]]),
    show(2000, [...shown, shown[2]]),
    show(3000, [shown[2], { ...shown[3], fill: 0 }]),
    show(4000),
  ];
  assert.deepEqual(points(frames), [
    { actor: 2, at_ms: 3000, percent: 87.2 },
    { actor: 3, at_ms: 2000, percent: 87.2 },
  ]);
});

test('saved numeric frames are re-importable and only retain eligible seconds', () => {
  const clip = [show(0), show(333), show(1000), show(2000), show(3000)];
  for (const frame of clip) {
    frame.bars = frame.bars.map((bar) => ({ ...bar, x: 100, y: 75, width: 42, keys: [1, 2, 3] }));
    frame.private = 'ignored';
  }
  const rounds = [
    {
      start: bounds.start,
      end: null,
      end_range_ms: [bounds.start + 1000, bounds.end],
      flags: ['hidden_end'],
    },
  ];
  const saved = savedTraceFrames(clip, rounds, 1440, 810);
  assert.equal(saved.length, 2);
  assert.equal(saved[1].time, bounds.start + 1000);
  assert.equal(saved[0].private, undefined);
  assert.equal(saved[1].bars[0].keys, undefined);
  assert.deepEqual(savedTraceFrames(saved, rounds, 1440, 810), saved);
  assert.deepEqual(points(saved), points(clip.slice(0, 3)));
  assert.equal(savedTraceFrames(clip, [{ ...rounds[0], flags: ['hidden_start'] }], 1440, 810), undefined);
  assert.throws(() => savedTraceFrames([clip[0], clip[0]], rounds, 1440, 810));
  clip[0].bars[0].x = NaN;
  assert.throws(() => savedTraceFrames(clip, rounds, 1440, 810));
});

test('an equipment slot needs an earlier reading and a second consecutive confirmation', () => {
  const samples = (slots, actor = 0) =>
    slots.map((n, i) => ({ point: { actor, at_ms: 1000 * i }, slots: n }));
  assert.deepEqual(slotIncreases(samples([0, 0, 1, 1, 0, 1, 1, 2])), [
    { actor: 0, from: 0, to: 1, start: 1000, end: 2000, index: 2 },
  ]);
  assert.deepEqual(slotIncreases([...samples([0, 1, 0, 1]), ...samples([1, 1, 1], 1)]), []);
  assert.deepEqual(slotIncreases(samples([0, 1, undefined, 1])), []);
  assert.deepEqual(slotIncreases(samples([1, 2, 2, 3, 3])), [
    { actor: 0, from: 1, to: 2, start: 0, end: 1000, index: 1 },
    { actor: 0, from: 2, to: 3, start: 2000, end: 3000, index: 3 },
  ]);
});
