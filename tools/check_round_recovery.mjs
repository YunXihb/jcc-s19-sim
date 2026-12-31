// Controlled corruption of shared numeric observations. No media or model.
// Agreement with the unmodified track is not independent game accuracy.
import { pathToFileURL } from 'node:url';
import { RoundGrid } from '../web/round-grid.mjs';
import { Vision } from '../web/vision.mjs';
import { roundExample } from '../web/round-example.mjs';

const tiles = Array.from({ length: 56 }, (_, cell) => {
  const row = Math.floor(cell / 7);
  return {
    cell,
    side: row > 3 ? 'board' : 'opponent',
    at: 'DCBAABCD'[row] + (row > 3 ? 1 + (cell % 7) : 7 - (cell % 7)),
  };
});
const track = (motion) => RoundGrid.track(motion, motion.first.bars, tiles, Vision);
const find = (frame, id) => frame?.units.find((u) => u.id === id);
const direct = (u) => u && u.id != null && !u.uncertain && !u.recovery && u.fill > 0 && u.barIndex >= 0;
const count = () => ({ trials: 0, recovered: 0, abstained: 0, wrong: 0, false_hp: 0, collateral: 0 });

export function checkRecovery(source = roundExample) {
  const ref = track(source);
  const results = {};
  const failures = [];
  for (const kind of ['hide_one', 'hide_two', 'flip_star', 'hide_and_flip']) {
    const length = kind === 'hide_two' ? 2 : 1;
    const groups = { stationary: count(), moving: count() };
    results[kind] = groups;
    for (let i = 1; i + length < ref.length; i++) {
      for (const u of ref[i].units.filter(direct)) {
        const context = ref.slice(i - 1, i + length + 1).map((f) => find(f, u.id));
        if (!context.every(direct)) continue;
        const same = context.every((p) => p.cell === u.cell);
        const group = same ? groups.stationary : groups.moving;
        const swaps =
          kind === 'hide_and_flip' ? ref[i].units.filter((p) => direct(p) && p.id !== u.id) : [null];
        for (const other of swaps) {
          const motion = { ...source, samples: source.samples.slice() };
          const flip = kind === 'flip_star' ? u : other;
          const removed = kind !== 'flip_star';
          const indices = [];
          for (let j = 0; j < length; j++) {
            const s = source.samples[i - 1 + j];
            const bars = s.bars.slice();
            if (flip) bars[flip.barIndex] = { ...bars[flip.barIndex], star: flip.star === 1 ? 2 : 1 };
            const idx = context[j + 1].barIndex;
            if (removed) bars.splice(idx, 1);
            indices.push(removed ? idx : -1);
            motion.samples[i - 1 + j] = { ...s, bars };
          }
          const test = track(motion);
          let abstained = false,
            wrong = false,
            falseHp = false,
            collateral = false;
          for (let j = 0; j < length; j++) {
            const actual = test[i + j],
              p = find(actual, u.id),
              expected = context[j + 1];
            if (!p) abstained = true;
            else {
              if (p.cell !== expected.cell || p.side !== expected.side || p.star !== expected.star)
                wrong = true;
              if (removed ? p.fill != null : p.fill !== expected.fill || p.barIndex !== expected.barIndex)
                falseHp = true;
            }
            // Another clearly visible reading must not be assigned to a
            // different opening instance as a side effect of this edit.
            for (const v of ref[i + j].units.filter(direct)) {
              if (v.id === u.id) continue;
              const n = v.barIndex - (indices[j] >= 0 && v.barIndex > indices[j] ? 1 : 0);
              if (actual.units.some((a) => a.barIndex === n && a.id != null && a.id !== v.id))
                collateral = true;
            }
          }
          group.trials++;
          if (wrong || falseHp) group.wrong++;
          else if (abstained) group.abstained++;
          else group.recovered++;
          if (falseHp) group.false_hp++;
          if (collateral) group.collateral++;
          if (wrong || falseHp || collateral)
            failures.push({
              kind,
              at_ms: ref[i].ms,
              instance: u.id + 1,
              other: other ? other.id + 1 : null,
              wrong,
              falseHp,
              collateral,
            });
        }
      }
    }
  }
  return {
    schema: 'jcc-recovery-check/1',
    reference: 'numeric_observations',
    frames: ref.length,
    results,
    failures,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const report = checkRecovery();
  console.log(JSON.stringify(report, null, 2));
  if (report.failures.length) process.exitCode = 1;
}
