import assert from 'node:assert/strict';
import test from 'node:test';
import { GridPortraits } from '../web/grid-portraits.mjs';

test('portraits use observed instances and avoid cropped, flat or overlapping material', () => {
  const bar = { x: 200, y: 100, width: 62, slots: 0 };
  const other = { ...bar, x: 318 };
  const crop = GridPortraits.region(bar, [bar, other], 600, 420);
  assert.equal(crop.x + crop.size / 2, 231);
  assert.equal(crop.y + crop.size / 2, 140);
  assert(GridPortraits.region({ ...bar, slots: 1 }, [], 600, 420).y > crop.y);
  assert.equal(GridPortraits.region(bar, [bar, { ...other, x: 201, y: 135 }], 600, 420), null);
  assert.equal(GridPortraits.region(bar, [], 212, 132), null);
  assert.equal(GridPortraits.quality(new Uint8ClampedArray(40 * 40 * 4)), 0);
});
test('same-name instances use distinct photos and missing frames cannot steal another instance', async () => {
  const bars = [
    { x: 200, y: 100, width: 62 },
    { x: 318, y: 100, width: 62 },
  ];
  const units = [
    { instance: 1, bar_index: 1, state: 'observed' },
    { instance: 2, bar_index: 0, state: 'observed' },
    { instance: 3, bar_index: 1, state: 'missing' },
  ];
  const data = {
    width: 600,
    height: 420,
    frames: [{ source_ms: 500, at_ms: 0, units, bars }],
    roster: [1, 2, 3].map((instance) => ({ instance, hero: 1 })),
  };
  const before = JSON.stringify(data);
  const photos = await GridPortraits.collect(data, async (t, boxes) =>
    boxes.map((box) => ({ score: 1, image: 'portrait-' + t + '-' + box.x }))
  );
  assert.equal(photos.size, 2);
  assert.notEqual(photos.get(1), photos.get(2));
  assert.equal(photos.has(3), false);
  assert.equal(JSON.stringify(data), before);
});

test('one corrected instance does not relabel its namesake or mutate saved observations', () => {
  const roster = [
    { instance: 1, hero: 2567 },
    { instance: 2, hero: 2567 },
    { instance: 3, hero: null },
    { instance: 4, hero: 5550 },
  ];
  const before = structuredClone(roster);
  const lib = { canvas: (kind, id) => kind + '/' + id };
  const crops = new Map([
    [1, 'crop1'],
    [2, 'crop2'],
    [3, 'crop3'],
  ]);
  const edits = new Map([
    [1, { photo: 'manual' }],
    [4, { hero: 5551 }],
  ]);
  const a = GridPortraits.resolve(roster, lib, crops, edits);
  assert.deepEqual([...a.photos.values()], ['manual', 'hero/2567', 'crop3', 'hero/5551']);
  assert.deepEqual([...a.sources.values()], ['手动换图', '图标库', '录像截取', '图标库']);
  assert.equal(a.roster[3].hero, 5551);
  assert.deepEqual(roster, before);
  const b = GridPortraits.resolve(roster, lib, crops, new Map([[2, { hero: null }]]));
  assert.equal(b.photos.get(2), 'crop2');
  assert.equal(b.roster[1].hero, null);
  assert.equal(b.roster[0].hero, 2567);
  assert.equal(GridPortraits.resolve(roster, { canvas: () => null }).photos.size, 0);
});
