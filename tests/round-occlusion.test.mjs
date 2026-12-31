import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import { roundExample } from '../web/round-example.mjs';
import { RoundGrid as R } from '../web/round-grid.mjs';
import { Vision } from '../web/vision.mjs';

const tiles = Array.from({ length: 56 }, (_, cell) => {
  const row = Math.floor(cell / 7);
  const side = row > 3 ? 'board' : 'opponent';
  const at = 'DCBAABCD'[row] + (row > 3 ? 1 + (cell % 7) : 7 - (cell % 7));
  return { cell, side, at };
});
const track = (m = roundExample) => R.track(m, m.first.bars, tiles, Vision);
const unit = (frame, id) => frame.units.find((u) => u.id === id);
const sample = (m, ms) => m.samples.find((s) => s.ms === ms);
const at = (frames, ms, id) => unit(R.readAt(frames, ms, 500), id);

test('at 8.49 s both copies remain distinct and D5 is supported by its own neighboring readings', () => {
  const prior = structuredClone(roundExample);
  const frames = track();
  const middle = R.readAt(frames, 8490, 500);
  assert.equal(middle.ms, 8000);
  assert.equal(middle.detected, 4);
  assert.equal(middle.units.length, 5);
  const target = unit(middle, 1);
  assert.equal(target.cell, 2);
  assert.equal(tiles[target.cell].at, 'D5');
  assert.equal(target.recovery, 'occlusion');
  assert.equal(target.uncertain, true);
  assert.deepEqual(target.between, [7500, 8500]);
  assert.equal(target.fill, null);
  assert.equal(unit(middle, 0).cell, 0);
  assert.equal(unit(middle, 0).fill, 0.969);
  assert.equal(at(frames, 7500, 1).fill, 0.391);
  assert.equal(at(frames, 8500, 1).fill, 0.297);
  assert.equal(at(frames, 13000, 2).recovery, 'occlusion');
  assert(frames.filter((f) => f.ms > 10000).every((f) => !unit(f, 1)));
  assert.deepEqual(roundExample, prior);
});

test('one damaged star marker preserves the observed bar and only estimates the identity', () => {
  const frames = track();
  for (const [ms, id, cell, star, fill] of [
    [5500, 1, 2, 1, 0.672],
    [9000, 3, 9, 2, 0.578],
  ]) {
    const p = at(frames, ms, id);
    assert.equal(p.recovery, 'identity');
    assert.equal(p.uncertain, true);
    assert.equal(p.star, star);
    assert.notEqual(p.measuredStar, p.star);
    assert.equal(p.cell, cell);
    assert.equal(p.fill, fill);
  }
  const altered = structuredClone(roundExample);
  sample(altered, 8000).bars.find((b) => b.side === 'board' && b.star === 2).star = 1;
  const frame = R.readAt(track(altered), 8490, 500);
  assert.equal(unit(frame, 3).fill, 0.875);
  assert.equal(unit(frame, 3).recovery, 'identity');
  assert.equal(unit(frame, 1).recovery, 'occlusion');
  assert.equal(new Set(frame.units.map((u) => u.id)).size, 5);
  assert.equal(new Set(frame.units.map((u) => u.cell)).size, 5);
});

function observations() {
  const first = structuredClone(roundExample.first);
  const bars = first.bars;
  const samples = Array.from({ length: 10 }, (_, i) => ({ ms: (i + 1) * 500, bars: structuredClone(bars) }));
  return { first, samples, step: 500 };
}

test('at 2 Hz a two-sample gap can use reliable endpoints but cannot seed an unbounded chain', () => {
  const m = observations();
  for (const s of m.samples.slice(2, 4)) s.bars.splice(1, 1);
  for (const ms of [1500, 2000]) {
    const u = at(track(m), ms, 1);
    assert.equal(u.recovery, 'occlusion');
    assert.deepEqual(u.between, [1000, 2500]);
    assert.equal(u.fill, null);
  }
  m.samples[4].bars.splice(1, 1);
  assert(
    track(m)
      .slice(3, 6)
      .every((f) => !unit(f, 1))
  );
});

test('abstains at ends, on cuts, overlapping bars, rival ownership, movement, and absent timing evidence', () => {
  const scenarios = {
    last: (m) => m.samples.splice(3),
    cut: (m) => {
      m.samples[2].bars = [];
    },
    differentCell: (m) => {
      m.samples[3].bars[1].x += 80;
    },
    conflict: (m) => {
      m.samples[2].bars.push({ ...m.first.bars[1], side: 'board' });
    },
    collision: (m) => {
      m.samples[2].bars.push({ ...m.first.bars[0] });
    },
    ambiguous: (m) => {
      m.samples[2].bars.push({ ...m.first.bars[1], x: 701, star: 2 });
    },
    sparse: (m) => {
      m.samples[2].ms += 100;
    },
    changedView: (m) => {
      m.samples[2].bars = m.samples[2].bars.map((b) => ({ ...b, x: b.x + 90 }));
    },
  };
  for (const [scenario, change] of Object.entries(scenarios)) {
    const m = observations();
    m.samples[2].bars.splice(1, 1);
    change(m);
    const f = track(m)[3];
    assert(!f.units.some((u) => u.id === 1 && u.recovery), scenario);
    assert.equal(new Set(f.units.map((u) => u.cell)).size, f.units.length);
  }
  const m = observations();
  m.first.bars.splice(1, 1);
  assert(!track(m)[0].units.some((u) => u.cell === 2));
});

test('a recovered cell cannot be counted as independent position evidence or a prediction input', () => {
  const f = track();
  const covered = f.filter((s) => s.ms >= 7500 && s.ms <= 8500);
  const prediction = {
    duration_ms: 9000,
    opening: { tick_ms: 500 },
    replay: { frames: Array.from({ length: 19 }, () => ({ actors: [{ hp: 10, cell: 42 }] })) },
  };
  assert.equal(R.firstSeparation(covered, [null, 0], prediction, 500), null);
  const input = (m) =>
    R.requestOf(
      m.first.bars.map((b, i) => ({ ...b, hero: i + 1, items: [], gearChecked: true })),
      { profile: 'jcc-19.4', round: '2-1', seed: 0 }
    );
  const m = structuredClone(roundExample);
  const baseline = input(m);
  m.samples = [];
  assert.deepEqual(input(m), baseline);
});

test('grid marks a missing bar, preserves the name and suppresses both kinds of inferred comparison', () => {
  const nodes = {};
  const env = {
    actions: {},
    inputs: {},
    changes: {},
    document: new EventTarget(),
    tiles,
    $: (q) => (nodes[q] ??= {}),
    esc: String,
    act: () => '',
    team: { opponent: '对方', board: '我方' },
    point: () => [0, 0],
    hex: 'M0,0',
    pct: (v) => (100 * v).toFixed(1) + '%',
    secs: (v) => (v / 1000).toFixed(2) + ' s',
    heroes: new Map([[1, { name: '萨勒芬妮' }]]),
    limit: (n) => n,
  };
  vm.runInNewContext(readFileSync(new URL('../web/round-view.js', import.meta.url), 'utf8'), env);
  const frames = track();
  const game = {
    focus: 1,
    points: [{}, { hero: 1 }],
    actorIds: [0, 1],
    prediction: { scores: [], duration_ms: 12000, opening: { tick_ms: 250 } },
  };
  for (const ms of [8000, 5500, 8500]) {
    const frame = R.readAt(frames, ms, 500);
    const token = env.roundToken(game, unit(frame, 1));
    env.drawRoundReadout(game, frame, [{ id: 1, cell: 2, fill: 0.8 }], ms / 250);
    assert.match(token, /萨勒芬妮/);
    if (ms === 8000) {
      assert.match(token, /遮挡/);
      assert.match(token, /7.50 s 和 8.50 s 同格/);
      assert.doesNotMatch(token, /<rect|NaN|0%/);
      assert.match(nodes['#seen-actor'].textContent, /D5 · 遮挡，血量未知/);
      assert.match(env.locationCount(frame), /可定位 5 枚 · 推定 1 枚/);
    }
    if (ms === 5500) {
      assert.match(token, /身份推定/);
      assert.match(token, /67.2%/);
    }
    const html = nodes['#round-readout'].innerHTML;
    if (ms === 8500) assert.match(html, /多 50.3 个百分点/);
    else assert.doesNotMatch(html, /个百分点/);
  }
});

test('a visibility gap without another stationary witness never creates a piece', () => {
  const m = observations();
  m.samples[1].bars = [m.samples[1].bars[3]];
  m.samples[1].bars[0].y -= 55;
  const frame = track(m)[2];
  assert.equal(frame.detected, 1);
  assert(!frame.units.some((u) => u.recovery));
});

test('every projected sample has unique identities and hexes even with concurrent dropouts', () => {
  for (let mask = 0; mask < 32; mask++) {
    const m = observations();
    m.samples[4].bars = m.samples[4].bars.filter((_, i) => !(mask & (1 << i)));
    const f = track(m)[5];
    const ids = f.units.filter((u) => u.id != null).map((u) => u.id);
    assert.equal(new Set(ids).size, ids.length);
    assert.equal(new Set(f.units.map((u) => u.cell)).size, f.units.length);
    assert.equal(f.detected, m.samples[4].bars.length);
    assert(f.units.every((u) => (u.recovery ? u.fill == null && u.uncertain : u.fill > 0)));
    if (mask === 31) assert.deepEqual(f.units, []);
  }
});
