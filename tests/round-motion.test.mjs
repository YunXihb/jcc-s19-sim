import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { roundExample } from '../web/round-example.mjs';
import { RoundGrid as R } from '../web/round-grid.mjs';
import { RoundData } from '../web/round-data.mjs';
import { Vision } from '../web/vision.mjs';

const tiles = Array.from({ length: 56 }, (_, cell) => {
  const r = Math.floor(cell / 7);
  return {
    cell,
    side: r > 3 ? 'board' : 'opponent',
    at: 'DCBAABCD'[r] + (r > 3 ? 1 + (cell % 7) : 7 - (cell % 7)),
  };
});
const track = (m) => R.track(m, m.first.bars, tiles, Vision);
const find = (frames, time) => frames.find((f) => f.ms === time);
const unit = (f) => f.units.find((u) => u.id === 3);
const data = (m) => RoundData.collect({ motion: m, projected: track(m), points: m.first.bars }, tiles);
function gap() {
  const m = structuredClone(roundExample);
  m.samples = m.samples.slice(0, 7);
  m.duration = m.samples.at(-1).ms;
  m.samples[2].bars = m.samples[2].bars.filter((p) => p.star !== 2);
  return m;
}

test('a moving gap has two timed positions and the original identity, never a made-up midpoint or HP', () => {
  const m = gap(),
    f = find(track(m), 1500);
  assert.equal(unit(f), undefined);
  assert.equal(f.units.length, 4);
  assert.deepEqual(f.transitions, [{ id: 3, from: 24, to: 9, between: [1000, 2000] }]);
  const d = data(m),
    u = d.frames.find((p) => p.at_ms === 1500).units[3];
  assert.equal(u.state, 'missing');
  assert.equal(u.instance, 4);
  assert.equal(u.from_cell, 24);
  assert.equal(u.to_cell, 9);
  assert.deepEqual(u.between_ms, [1000, 2000]);
  assert.equal(u.cell, null);
  assert.equal(u.hp_pct, null);
  assert.equal(d.coverage.hp_missing, 1);
  assert.equal(d.coverage.missing, 1);
  assert.equal(d.coverage.inferred, 0);
  assert.equal(d.coverage.movement_gaps, 1);
});

test('real intermediate observations can be added around a move, without shifting the missing sample', async () => {
  const m = gap(),
    requests = [];
  const probe = (time, hints) => {
    const ms = time - m.first.time;
    requests.push(ms);
    assert.deepEqual(hints, []);
    const bars = structuredClone(roundExample.samples[2].bars);
    bars.find((p) => p.star === 2).fill = ms < 1500 ? 0.913 : 0.879;
    return { time, stage: '2-1', bars };
  };
  const refined = await R.refineMotion(m, tiles, Vision, probe);
  assert.deepEqual(requests, [1375, 1625]);
  const out = track(refined);
  assert.deepEqual(
    out.filter((f) => !f.supplemental),
    track(m)
  );
  assert.equal(unit(find(out, 1375)).cell, 17);
  assert.equal(unit(find(out, 1625)).fill, 0.879);
  assert.equal(unit(find(out, 1500)), undefined);
  const d = data(refined);
  assert.equal(d.coverage.supplemental_frames, 2);
  assert.equal(d.coverage.hp_missing, 1);
  assert.equal(d.coverage.window, data(m).coverage.window);
  assert.equal(d.frames.find((f) => f.at_ms === 1375).units[3].hp_pct, 91.3);
  const wrong = await R.refineMotion(m, tiles, Vision, (time, hints) => {
    const f = probe(time, hints);
    f.bars.find((p) => p.star === 2).x += 94;
    return f;
  });
  assert.deepEqual(track(wrong), track(m));
});

test('absence alone never implies motion across a cut, unresolved collision, competitor or final exit', () => {
  for (const change of [
    (m) => m.samples.splice(3),
    (m) => {
      m.samples[2].bars = [];
    },
    (m) => m.samples[2].bars.push({ ...m.samples[2].bars[0] }),
    (m) => m.samples[2].bars.push({ ...m.samples[2].bars.at(-1), star: 3, x: 970, y: 300 }),
    (m) => m.samples.splice(3, 1),
  ]) {
    const m = gap();
    change(m);
    assert(!find(track(m), 1500).transitions?.length);
  }
});

test('the selected actor readout retains both endpoints and no simulated percentage in a movement gap', () => {
  const m = gap(),
    frame = find(track(m), 1500);
  const game = { points: m.first.bars, focus: 3, observations: data(m) };
  const nodes = {};
  const env = {
    actions: {},
    inputs: {},
    changes: {},
    document: new EventTarget(),
    tiles,
    $: (q) => (nodes[q] ??= {}),
    team: { board: '我方', opponent: '对方' },
    heroes: new Map(),
    esc: String,
    secs: (t) => (t / 1000).toFixed(2) + ' s',
  };
  vm.runInNewContext(readFileSync(new URL('../web/round-view.js', import.meta.url), 'utf8'), env);
  env.drawRoundReadout(game, frame, [], null);
  assert.match(nodes['#seen-actor'].textContent, /4 号.*A4.*C5/);
  assert.match(nodes['#round-readout'].innerHTML, /1.00 s.*A4.*2.00 s.*C5/);
  assert.doesNotMatch(nodes['#seen-actor'].textContent, /阵亡|%/);
  assert.match(env.locationCount(frame, game), /4 号/);
});

test('every isolated one- and two-sample moving dropout with clear endpoints retains its endpoint evidence', () => {
  const source = roundExample,
    ref = track(source);
  const direct = (u) => u?.id != null && !u.uncertain && !u.recovery && u.barIndex >= 0;
  let linked = 0;
  for (const count of [1, 2]) {
    for (let i = 1; i + count < ref.length; i++) {
      for (const target of ref[i].units.filter(direct)) {
        const rows = ref.slice(i - 1, i + count + 1).map((f) => f.units.find((p) => p.id === target.id));
        if (!rows.every(direct) || rows[0].cell === rows.at(-1).cell) continue;
        const m = structuredClone(source);
        for (let j = 0; j < count; j++) m.samples[i - 1 + j].bars.splice(rows[j + 1].barIndex, 1);
        const recovered = track(m);
        for (const f of recovered.slice(i, i + count)) {
          assert(!f.units.some((u) => u.id === target.id));
          const info = f.transitions?.find((p) => p.id === target.id);
          assert.equal(info?.from, rows[0].cell);
          assert.equal(info?.to, rows.at(-1).cell);
          assert.deepEqual(info.between, [ref[i - 1].ms, ref[i + count].ms]);
        }
        linked++;
      }
    }
  }
  assert.equal(linked, 21);
});
