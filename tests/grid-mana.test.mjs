import assert from 'node:assert/strict';
import test from 'node:test';
import { Vision } from '../web/vision.mjs';
import { RoundData } from '../web/round-data.mjs';
import { RoundGrid } from '../web/round-grid.mjs';
import { GridVideo } from '../web/grid-video.mjs';
import { roundExample } from '../web/round-example.mjs';
import { GridAnimation } from '../web/grid-animation.mjs';

function meter(hp, mp) {
  const width = 148,
    height = 80;
  const data = new Uint8ClampedArray(width * height * 4);
  const paint = (x, y, w, h, color) => {
    for (let j = y; j < y + h; j++)
      for (let i = x; i < x + w; i++) data.set([...color, 255], (j * width + i) * 4);
  };
  paint(32, 23, Math.round(hp * 62), 5, [51, 214, 52]);
  paint(32, 30, Math.round(mp * 62), 3, [19, 111, 212]);
  const image = { width, height, data },
    bar = { x: 32, y: 25, width: 62, side: 'board', fill: hp };
  return { image, bar, paint, read: () => Vision.gauge(image, bar) };
}

test('mana strips survive low HP, read a true zero, and abstain on a covered or clipped strip', () => {
  for (const hp of [1, 0.35, 0.1]) {
    for (const q of [0, 0.25, 0.5, 1]) {
      const f = meter(hp, q);
      assert(Math.abs(f.read().mana_fill - q) < 0.02);
      assert.equal(Vision.manaFill(f.image, f.bar), f.read().mana_fill);
    }
  }
  const f = meter(0.35, 0.45);
  f.paint(32, 29, 62, 4, [235, 235, 235]);
  assert.equal(f.read().mana_fill, null);
  f.paint(32, 28, 62, 22, [15, 133, 223]);
  assert.equal(f.read().mana_fill, null);
  assert.equal(Vision.manaFill(f.image, { ...f.bar, y: 78 }), null);
  assert.equal(Vision.manaFill(f.image, { ...f.bar, x: -1 }), null);
});

test('live readings follow the matched bar across reordered frames and are NOT forward-filled', () => {
  const { first, samples } = structuredClone(roundExample);
  const frames = [
    first,
    ...samples
      .slice(0, 3)
      .map((s) => ({ ...first, time: first.time + s.ms, bars: s.bars.slice().reverse() })),
  ];
  frames[1].bars.find((b) => b.x === 622).mana_fill = 0.75;
  frames[1].bars.find((b) => b.x === 464).mana_fill = 0;
  frames[2].bars.find((b) => b.x === 622).mana_fill = 4;
  const motion = RoundGrid.measurements(frames, first.time, first.time + 1500, 500);
  const points = motion.first.bars;
  const projected = RoundGrid.track(motion, points, GridVideo.tiles, Vision);
  const data = RoundData.collect({ motion, points, projected }, GridVideo.tiles);
  assert.equal(data.frames[0].units[4].mana_pct, 59.4);
  assert.equal(data.frames[1].units[1].mana_pct, 75);
  assert.equal(data.frames[1].units[0].mana_pct, 0);
  assert.equal(data.frames[2].units[1].mana_pct, null);
  assert.equal(data.frames[3].units[1].mana_pct, null);
  const playback = GridAnimation.prepare(data);
  assert.equal(playback.at(650).pieces[1].mana, 75);
  assert.equal(playback.at(1200).pieces[1].mana, null);
  assert.equal(playback.at(650).pieces[0].mana, 0);
  assert(!JSON.stringify(data).includes('mana_fill'));
});
