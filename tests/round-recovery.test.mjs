import assert from 'node:assert/strict';
import test from 'node:test';
import { roundExample } from '../web/round-example.mjs';
import { RoundGrid } from '../web/round-grid.mjs';
import { Vision } from '../web/vision.mjs';
import { checkRecovery } from '../tools/check_round_recovery.mjs';

const tiles = Array.from({ length: 56 }, (_, cell) => {
  const row = Math.floor(cell / 7);
  return {
    cell,
    side: row > 3 ? 'board' : 'opponent',
    at: 'DCBAABCD'[row] + (row > 3 ? 1 + (cell % 7) : 7 - (cell % 7)),
  };
});
const bars = (m, ms) => m.samples.find((f) => f.ms === ms).bars;
const at = (m, ms) => RoundGrid.track(m, m.first.bars, tiles, Vision).find((f) => f.ms === ms);

test('a covered ally cannot take a stationary ally’s visible bar when the latter is read at the wrong star', () => {
  const m = structuredClone(roundExample);
  for (const ms of [8500, 9000]) {
    const b = bars(m, ms);
    b.splice(
      b.findIndex((p) => p.x === 886),
      1
    );
  }
  const frame = at(m, 9000);
  const first = frame.units.find((u) => u.id === 3),
    second = frame.units.find((u) => u.id === 4);
  assert.equal(first.cell, 9);
  assert.equal(first.recovery, 'identity');
  assert.equal(first.fill, 0.578);
  assert.equal(second.cell, 33);
  assert.equal(second.recovery, 'occlusion');
  assert.equal(second.fill, null);
});

test('a missing rank uses the instance height, and an unknown bar with no independent witness stays unknown', () => {
  const m = structuredClone(roundExample);
  bars(m, 3000).find((b) => b.x === 547).star = 2;
  const p = at(m, 3000).units.find((u) => u.id === 2);
  assert.equal(p.cell, 1);
  assert.equal(p.recovery, 'identity');
  assert.equal(p.measuredStar, 2);
  for (const ms of [19000, 19500]) {
    const n = structuredClone(roundExample);
    const b = bars(n, ms);
    b.splice(
      b.findIndex((v) => v.side === 'opponent'),
      1
    );
    b[0].star = 2;
    const f = at(n, ms);
    assert.equal(f.units.length, 1);
    assert.equal(f.units[0].id, null);
    assert.equal(f.units[0].uncertain, true);
  }
});

test('exhaustive numeric mask checks distinguish recovery, abstention, wrong binding and made-up health', () => {
  const r = checkRecovery();
  assert.equal(r.frames, 56);
  assert.deepEqual(r.failures, []);
  for (const v of Object.values(r.results)) {
    for (const stats of Object.values(v)) {
      assert.equal(stats.recovered + stats.abstained + stats.wrong, stats.trials);
      assert.equal(stats.false_hp, 0);
      assert.equal(stats.collateral, 0);
    }
    assert(v.stationary.trials > 100);
    assert(v.stationary.recovered > v.stationary.abstained);
    assert(v.moving.trials > 0);
    assert.equal(v.moving.recovered, 0);
  }
});

function formation(fps) {
  const cells = [0, 1, 2, 3, 4, 5, 6, 10, 49, 50, 51, 52, 53, 54, 55, 45];
  const rows = { 0: [-5, 80, 120], 1: [36, 83, 163], 6: [-5, 105, 450], 7: [40, 111, 531] };
  const pieces = cells.map((cell, id) => {
    const [cx, dx, cy] = rows[Math.floor(cell / 7)];
    const slots = id % 3;
    return {
      ...tiles[cell],
      star: 1 + (id % 2),
      width: 62,
      x: 720 - 31 + cx + ((cell % 7) - 3) * dx,
      y: cy - (slots ? 25 : 0) + ((id % 5) - 2) * 2,
      slots,
      fill: 0.99 - id * 0.005,
    };
  });
  return {
    first: { time: 1000, width: 1440, height: 1080, clock: { scale: 1, y: 56 }, bars: pieces },
    step: 1000 / fps,
    samples: Array.from({ length: 4 * fps }, (_, i) => ({
      ms: Math.round(((i + 1) * 1000) / fps),
      bars: pieces
        .map((p, id) => ({
          ...p,
          x: p.x + (((i + id) % 3) - 1),
          y: p.y + (((i + 2 * id) % 3) - 1),
          fill: p.fill - i * 0.019,
        }))
        .reverse(),
    })),
  };
}

test('8v8 with repeated stars, shuffled detector order, jitter and simultaneous occlusion at 2–4 Hz', () => {
  for (const fps of [2, 3, 4]) {
    for (let k = 0; k < 16; k++) {
      const m = formation(fps),
        f = m.samples[fps];
      const other = (k + 3) % 16;
      const faulty = f.bars[15 - other];
      faulty.star = 3 - faulty.star;
      faulty.slots = faulty.slots ? 0 : 1;
      f.bars.splice(15 - k, 1);
      const frame = at(m, f.ms);
      assert.equal(frame.detected, 15);
      assert.equal(frame.units.length, 16);
      for (const [id, ref] of m.first.bars.entries()) {
        const seen = frame.units.find((u) => u.id === id);
        assert.equal(seen?.cell, ref.cell, 'id ' + id + ' at ' + fps + ' fps');
        if (id === k) {
          assert.equal(seen.recovery, 'occlusion');
          assert.equal(seen.fill, null);
        } else {
          assert.equal(seen.fill, ref.fill - fps * 0.019);
          if (id === other) assert.equal(seen.recovery, 'identity');
          else assert.equal(seen.recovery, undefined);
        }
      }
    }
  }
});

test('long gaps, overlapping candidates and one Hz scans do not silently restore absent HP', () => {
  for (const fps of [1, 2, 3, 4]) {
    const m = formation(fps);
    for (const f of m.samples.slice(1, 1 + (fps === 1 ? 1 : fps + 1))) f.bars.pop();
    const f = at(m, m.samples[1].ms);
    assert(!f.units.some((u) => u.id === 0));
  }
  const m = formation(2);
  const b = m.samples[2].bars;
  b[b.length - 1].star = 2;
  b.push({ ...b.at(-1), x: b.at(-1).x + 2 });
  const conflict = at(m, 1500);
  assert(!conflict.units.some((u) => u.id === 0));
});
