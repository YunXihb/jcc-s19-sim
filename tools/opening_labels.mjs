#!/usr/bin/env node
// Build a small reference palette from reviewed opening pictures only.
// Usage: node tools/opening_labels.mjs out/audit/media > web/opening-labels.mjs
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Vision } from '../web/vision.mjs';
import { RoundGrid } from '../web/round-grid.mjs';

const dir = process.argv[2];
assert(dir, 'please supply the directory containing the reviewed local recordings');
const read = (name) => JSON.parse(readFileSync(new URL('../' + name, import.meta.url)));
const { heroes, items } = read('data/catalog.json');
const { clips, rounds } = read('data/observations.json');
function picture(file, time) {
  const rgba = execFileSync(
    'ffmpeg',
    [
      '-nostdin',
      '-loglevel',
      'error',
      '-protocol_whitelist',
      'file,pipe',
      '-ss',
      String(time / 1000),
      '-i',
      file,
      '-vf',
      'scale=1440:-2',
      '-frames:v',
      '1',
      '-an',
      '-pix_fmt',
      'rgba',
      '-f',
      'rawvideo',
      'pipe:1',
    ],
    { maxBuffer: 16 << 20 }
  );
  return Vision.analyze({ width: 1440, height: rgba.length / 5760, data: rgba }, time, { labels: true });
}

function scanFile(file, seconds) {
  const cli = fileURLToPath(new URL('./analyze_recording.mjs', import.meta.url));
  return JSON.parse(
    execFileSync(process.execPath, [cli, file, '--seconds', String(seconds), '--fps', '2', '--frames'], {
      maxBuffer: 24 << 20,
    })
  );
}

// One small, reproducible example for the grid tutorial. It retains only
// detections, never source pixels, a preset formation or a simulated result.
if (process.argv[3] === '--example') {
  const file = join(dir, clips.H.file);
  const report = scanFile(file, 88);
  const coarse = report.rounds.find((r) => r.stage === '2-1');
  const bounds = await RoundGrid.refineBounds(report.frames, coarse, (t) => picture(file, t));
  const { start, end, stage, duration_ms, outcome, damage } = bounds.round;
  assert.ok(end && start && duration_ms > 0);
  bounds.extra.push(picture(file, start));
  const motion = await RoundGrid.alignedMotion(report.frames, bounds, null, report.fps, (t) =>
    picture(file, t)
  );
  assert.equal(motion.first.bars.length, 5);
  const reviewed = read('examples/observed-timed.json');
  // The previously reviewed portrait mappings are only for the score table.
  // Require both the photographed scores and the corresponding starter slots.
  assert.deepEqual(
    damage,
    reviewed.actual.units.map((u) => u.damage)
  );
  assert.equal(outcome, reviewed.actual.outcome);
  const scores = reviewed.actual.units.map(({ actor }) => {
    const { hero, at } = reviewed.request.board[actor];
    return { side: 'board', at, hero: heroes.find((h) => h.name === hero).id };
  });
  console.log('// Reviewed H 2-1, sampled at 2 Hz. Rebuild with tools/opening_labels.mjs --example.');
  console.log(
    '// No original media or simulation. The scoring metadata stays separate from the first frame.'
  );
  console.log('export const roundExample = {');
  console.log('  first: ' + JSON.stringify(motion.first) + ',');
  console.log('  step: ' + motion.step + ',');
  console.log('  samples: [');
  for (const sample of motion.samples) console.log('    ' + JSON.stringify(sample) + ',');
  console.log('  ],');
  console.log(
    '  result: ' + JSON.stringify({ stage, start, end, duration_ms, outcome, damage, scores }) + ','
  );
  console.log('};');
} else if (process.argv[3] === '--measure') {
  // Counts are coverage, not recognition accuracy. No manual lineup, score or
  // winner is supplied in this branch. Process the raw media from scratch.
  const { openingColors } = await import('../web/opening-labels.mjs');
  const heroIds = new Set(heroes.map((h) => h.id)),
    gearIds = new Set(items.map((e) => e.id));
  const results = [];
  for (const [clip, source] of Object.entries(clips)) {
    const file = join(dir, source.file);
    const report = scanFile(file, source.seconds);
    for (const r of report.rounds.filter((r) => r.start < (source.exclude_tail_ms ?? Infinity))) {
      const result = { clip, stage: r.stage, ready: false };
      results.push(result);
      const bounds = await RoundGrid.refineBounds(report.frames, r, (t) => picture(file, t));
      if (!bounds) {
        result.skip = r.flags.includes('scouting') ? 'scouting' : 'hidden_start';
        continue;
      }
      const time = bounds.round.start;
      const first = RoundGrid.firstFrame(time, [picture(file, time)]);
      if (!first) {
        result.skip = 'incomplete_first_frame';
        continue;
      }
      const points = first.bars.map((b) =>
        RoundGrid.suggestOpening(b, { ...b, items: [] }, Vision, openingColors, heroIds, gearIds)
      );
      result.bars = points.length;
      result.positions = points.filter((p) => p.at).length;
      result.suggested = points.filter((p) => p.hero).length;
      if (!RoundGrid.missing(points) && RoundGrid.activeStage(first.stage)) {
        const req = RoundGrid.requestOf(points, { round: first.stage, seed: 0, profile: 'jcc-19.4' });
        const binary = fileURLToPath(new URL('../target/release/jcc-s19-sim', import.meta.url));
        const prediction = JSON.parse(
          execFileSync(binary, ['replay', '-'], {
            input: JSON.stringify(req),
            maxBuffer: 16 << 20,
          })
        );
        result.ready = true;
        result.prediction = { outcome: prediction.outcome, duration_ms: prediction.duration_ms };
      }
    }
  }
  const sum = (key) => results.reduce((n, row) => n + (row[key] ?? 0), 0);
  console.log(
    JSON.stringify(
      {
        clips: Object.keys(clips).length,
        rounds: results.length,
        visible: results.filter((r) => r.bars).length,
        ready: sum('ready'),
        bars: sum('bars'),
        positions: sum('positions'),
        suggested: sum('suggested'),
        results,
      },
      null,
      2
    )
  );
} else {
  assert.equal(process.argv[3], undefined, 'expected --example, --measure, or no switch');
  const cases = read('examples/observed-set.json').cases;
  const reviewed = read('examples/observed-timed.json').request;
  const unit = [],
    gear = [];
  // Reviewed onset or a still frame from before the reset, never later gameplay.
  const earlier = { 'X/2-1': 115333, 'Y/2-3': 67000, 'Y/2-2': 1750, 'H/2-1': 47725, 'A/2-1': 85550 };
  for (const row of rounds.filter((r) => r.case != null || r.timed_case)) {
    const formation = row.timed_case ? reviewed : cases[row.case].payload.request;
    const time = earlier[row.clip + '/' + row.stage] ?? row.start_ms;
    assert(time <= row.start_ms);
    const frame = picture(join(dir, clips[row.clip].file), time);
    for (const side of ['board', 'opponent']) {
      for (const u of formation[side]) {
        const found = frame.bars.filter(
          (b) => b.side === side && b.at === u.at && b.star === (u.star ?? formation.star)
        );
        assert.equal(found.length, 1, [row.clip, row.stage, side, u.at].join(' '));
        const b = found[0];
        const hero = heroes.filter((h) => h.name === u.hero);
        assert.equal(hero.length, 1);
        assert.equal(b.keys.unit.length, 40);
        unit.push({ id: hero[0].id, star: b.star, key: b.keys.unit });
        // Deliberately never inspect timed_items, score rows, duration, or winner.
        for (const [i, name] of (u.items || []).entries()) {
          const item = items.filter((it) => it.name === name);
          assert.equal(item.length, 1);
          assert.equal(b.keys.gear[i].length, 40);
          gear.push({ id: item[0].id, key: b.keys.gear[i] });
        }
      }
    }
  }
  console.log('// Opening color statistics from five previously annotated examples. No raw images.');
  console.log(
    '// Regenerate with tools/opening_labels.mjs. These are suggestions, not independent validation.'
  );
  console.log('export const openingColors = {');
  for (const [kind, entries] of Object.entries({ unit, gear })) {
    console.log('  ' + kind + ': [');
    for (const e of entries.sort((a, b) => a.id - b.id)) console.log('    ' + JSON.stringify(e) + ',');
    console.log('  ],');
  }
  console.log('};');
}
