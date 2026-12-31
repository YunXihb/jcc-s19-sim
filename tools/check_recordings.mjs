#!/usr/bin/env node
// Cross-check manually reviewed observations and case attribution. Optionally
// compare fresh ffmpeg measurements or saved CLI reports to those labels.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { traceSamples, traceRoster, savedTraceFrames, slotIncreases } from '../web/trace.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const read = (file) => JSON.parse(readFileSync(file, 'utf8'));
const { values: options } = parseArgs({
  options: {
    media: { type: 'string' },
    reports: { type: 'string' },
    save: { type: 'string' },
    help: { type: 'boolean' },
  },
});
if (options.help) {
  console.log(
    'node tools/check_recordings.mjs [--media VIDEO_DIRECTORY [--save JSON_DIRECTORY] | --reports JSON_DIRECTORY]'
  );
  process.exit(0);
}
assert(!(options.media && options.reports), 'choose one measurement source');
assert(!options.save || options.media, '--save needs fresh measurements from --media');
const { schema, sources, clips, rounds } = read(join(root, 'data/observations.json'));
const { cases } = read(join(root, 'examples/observed-set.json'));
const timedCase = read(join(root, 'examples/observed-timed.json'));
const holdout = rounds.filter((r) => clips[r.clip].holdout);
assert.equal(schema, 'jcc-observations/1');
const ids = new Set(),
  used = new Set();
const labelled = new Map();
let readings = 0,
  tracked = 0;
for (const r of rounds) {
  const clip = clips[r.clip],
    id = clip.source + '/' + r.stage;
  assert(
    sources.some((s) => s.id === clip.source),
    id
  );
  assert(!ids.has(id), 'duplicate game and stage ' + id);
  ids.add(id);
  assert(r.note && r.start_ms >= 0 && r.start_ms < clip.seconds * 1000, id);
  assert(r.end_ms === null || (r.end_ms > r.start_ms && r.end_ms <= clip.seconds * 1000), id);
  assert([null, 'board', 'opponent', 'double_ko', 'timeout'].includes(r.outcome), id);
  assert(
    r.damage.every((n) => Number.isSafeInteger(n) && n >= 0),
    id
  );
  if (clip.holdout) {
    assert(r.outcome && Number.isFinite(r.manual_start_s), id);
    assert(Math.abs(r.manual_start_s * 1000 - r.start_ms) <= 2000, id + ' manually marked start');
  }
  if (r.case == null && !r.timed_case) continue;
  const key = r.timed_case ? 'timed' : r.case;
  assert(!used.has(key), id);
  used.add(key);
  const { request, runs, actual } = r.timed_case ? timedCase : cases[r.case].payload;
  if (r.timed_case) {
    assert.equal(r.case, undefined);
    assert.equal(request.board[1].hero, '芸阿娜');
    assert.deepEqual(request.board[1].timed_items, [{ at_ms: 1500, item: '反曲之弓' }]);
    assert.deepEqual(request.board[0].timed_items, [{ at_ms: 12500, item: '负极斗篷' }]);
  }
  for (const proof of r.gear_frames ?? []) {
    const unit = request.board[proof.actor];
    assert(unit && proof.at_ms >= 0 && proof.at_ms < clip.seconds * 1000, id);
    if (proof.effective_ms != null) {
      assert(proof.at_ms >= r.start_ms && proof.at_ms <= r.start_ms + proof.effective_ms, id);
      assert(
        unit.timed_items.some((g) => g.at_ms === proof.effective_ms && g.item === proof.item),
        id
      );
    } else {
      assert(proof.at_ms < r.start_ms && unit.items.includes(proof.item), id);
    }
  }
  assert(runs > 0 && actual.outcome, id);
  assert.equal(request.round, r.stage, id);
  assert.equal(actual.outcome, r.outcome, id);
  assert.equal(actual.duration_ms, r.end_ms == null ? undefined : r.end_ms - r.start_ms, id);
  const units = ['board', 'opponent']
    .flatMap((side) => request[side].map((m) => ({ side, star: m.star ?? request.star ?? 2 })))
    .map((m, actor) => ({ ...m, actor }));
  const eligible = new Set(traceRoster(units).map((m) => m.actor));
  const labels = actual.health || [];
  const keys = new Set();
  for (const p of labels) {
    const key = p.actor + '/' + p.at_ms;
    assert(eligible.has(p.actor) && !keys.has(key), id + ' ambiguous or duplicate point');
    assert(p.at_ms >= 0 && p.at_ms % 1000 === 0 && p.at_ms <= (actual.duration_ms ?? 45000), id);
    assert(p.percent > 0 && p.percent <= 100, id);
    keys.add(key);
  }
  readings += labels.length;
  tracked += new Set(labels.map((p) => p.actor)).size;
  labelled.set(r, { units, labels });
  const damage = actual.units.filter((u) => u.damage != null);
  assert(
    damage.every((u) => request.board[u.actor]),
    id
  );
  assert.equal(new Set(damage.map((u) => u.actor)).size, damage.length, id);
  assert.deepEqual(
    damage.map((u) => u.damage),
    r.damage,
    id
  );
}
assert.equal(used.size, cases.length + 1, 'missing source attribution');
let extra = 0,
  frames = 0,
  measured = 0;
if (options.media || options.reports) {
  for (const [name, clip] of Object.entries(clips)) {
    const report = options.media
      ? JSON.parse(
          execFileSync(
            process.execPath,
            [
              join(root, 'tools/analyze_recording.mjs'),
              join(options.media, clip.file),
              '--seconds',
              String(clip.seconds),
              '--fps',
              '3',
              ...(rounds.some((r) => r.clip === name && labelled.get(r)?.labels.length) ? ['--frames'] : []),
            ],
            { maxBuffer: 16 << 20, encoding: 'utf8' }
          )
        )
      : read(join(options.reports, clip.file.replace(/\.mp4$/, '.json')));
    assert.equal(report.schema, 'jcc-vision/1');
    assert.equal(report.file, clip.file);
    assert.equal(report.start_ms, 0);
    assert.equal(report.fps, 3);
    assert(Math.abs(report.samples - clip.seconds * 3) <= 4, 'incomplete recording ' + name);
    frames += report.samples;
    extra += report.extra_samples ?? 0;
    const expected = rounds.filter((r) => r.clip === name);
    // X and Y overlap deliberately. The truncated start at X's end belongs to Y.
    const actual = report.rounds.filter((r) => r.start < (clip.exclude_tail_ms ?? Infinity));
    assert.equal(actual.length, expected.length, 'round count ' + name);
    for (const [i, r] of expected.entries()) {
      const hit = actual[i],
        label = name + ' ' + r.stage;
      assert.equal(hit.stage, clip.stage_hidden ? null : r.stage, label + ' stage');
      if (clip.holdout) assert(Math.abs(hit.start - r.manual_start_s * 1000) <= 2000, label + ' start');
      assert(Math.abs(hit.start - r.start_ms) <= 1000, label + ' countdown');
      if (r.end_ms == null) assert.equal(hit.end, null, label + ' hidden end');
      else assert(hit.end != null && Math.abs(hit.end - r.end_ms) <= 1000, label + ' last health bar');
      assert.equal(
        hit.duration_ms == null,
        !!r.estimated_start || r.end_ms == null,
        label + ' duration eligibility'
      );
      assert.equal(hit.outcome, r.outcome, label + ' outcome');
      assert.deepEqual(hit.damage, r.damage, label + ' scoreboard');
      if (labelled.get(r)?.labels.length) {
        // Stop before a hidden ending. Don't infer missing bars or deaths.
        assert(report.frames, label + ' requires --frames');
        const { units, labels } = labelled.get(r);
        const end = r.end_ms ?? hit.end_range_ms?.[0];
        assert(end >= r.start_ms, label + ' missing observation window');
        const samples = traceSamples(units, report.frames, { start: r.start_ms, end, stage: r.stage });
        if (r.timed_case) {
          const changes = slotIncreases(samples);
          assert.equal(changes.length, r.gear_frames.length, label + ' changed slots');
          for (const g of r.gear_frames) {
            assert(
              changes.some((c) => c.actor === g.actor && c.start < g.effective_ms && g.effective_ms <= c.end),
              label + ' ' + g.item
            );
          }
        }
        const saved = savedTraceFrames(report.frames, report.rounds, report.width, report.height);
        assert.deepEqual(
          traceSamples(units, saved, { start: r.start_ms, end, stage: r.stage }),
          samples,
          label + ' saved frames'
        );
        assert.deepEqual(
          samples.map((s) => s.point),
          labels,
          label + ' health traces'
        );
      }
      measured++;
    }
    if (options.save) {
      mkdirSync(options.save, { recursive: true });
      writeFileSync(join(options.save, clip.file.replace(/\.mp4$/, '.json')), JSON.stringify(report) + '\n');
    }
  }
}
console.log(
  JSON.stringify(
    {
      sources: sources.length,
      clips: Object.keys(clips).length,
      rounds: rounds.length,
      outcomes: rounds.filter((r) => r.outcome).length,
      damage_entries: rounds.flatMap((r) => r.damage).length,
      visible_ends: rounds.filter((r) => r.end_ms != null).length,
      timed: rounds.filter((r) => r.end_ms != null && !r.estimated_start).length,
      holdout_rounds: holdout.length,
      max_start_offset_ms: Math.max(...holdout.map((r) => Math.abs(r.start_ms - r.manual_start_s * 1000))),
      cases: cases.length,
      timed_cases: rounds.filter((r) => r.timed_case).length,
      health_actors: tracked,
      health_readings: readings,
      measured,
      frames,
      extra,
    },
    null,
    2
  )
);
