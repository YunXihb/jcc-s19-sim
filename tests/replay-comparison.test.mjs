import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const scripts = ['playback', 'studies', 'capture']
  .map((file) => readFileSync(new URL('../web/' + file + '.js', import.meta.url), 'utf8'))
  .join('\n');
function fixture() {
  const events = [];
  const request = { round: '2-1', board: [{ hero: 1553 }], opponent: [{ hero: 2567 }], seed: 0 };
  const report = { opening: { request }, seed: 0, outcome: 'opponent', duration_ms: 15250 };
  const sample = {
    mean_duration_ms: 15250,
    totals: { board_wins: 0, opponent_wins: 1, double_ko: 0, timeout: 0 },
    outcome_order: ['board', 'opponent', 'double_ko', 'timeout'],
  };
  const env = {
    document: new EventTarget(),
    actions: {},
    inputs: {},
    changes: {},
    modal: { open: false },
    state: { page: 'replay', report, request: { seed: 921, board: [] } },
    $: () => null,
    clone: structuredClone,
    task: (fn) => fn(),
    ask: (title, copy, button, fn) => {
      env.confirm = fn;
    },
    go: (page) => {
      env.state.page = page;
      events.push(page);
    },
    api: (method, payload) => {
      events.push([method, payload]);
      return sample;
    },
  };
  vm.runInNewContext(
    scripts +
      `
    pause = () => {};
    actions.reviewScore = key => actions.reviewed = key;
    Object.assign(globalThis, { player, scan, evidence });
  `,
    env
  );
  const round = { stage: '2-1', start: 48000, flags: [], outcome: 'opponent', damage: [1085, 767] };
  env.scan.report = { rounds: [round] };
  env.player.original = { report: env.scan.report, index: 0 };
  env.evidence.start = 48000;
  return { env, events, sample, request, round };
}

test('replay comparison uses just the exact displayed opening and seed, and waits for scoring', async () => {
  const { env, events, request } = fixture();
  await env.actions.compareReplay();
  assert.deepEqual(structuredClone(events), [['sample', { request, runs: 1 }], 'actual']);
  assert.notEqual(env.state.metrics.request, request);
  assert.equal(env.actions.reviewed, '0');
  assert.equal(env.evidence.outcome, '');
  assert.equal(env.evidence.start, 48000);
  env.evidence.outcome = 'board';
  await env.actions.compareReplay();
  assert.equal(env.evidence.outcome, 'board');
  assert.equal(events.length, 3);
});

test('never infer the attached recording from a reused stage or stale timestamp', async () => {
  for (const change of [
    (e) => {
      e.player.original = null;
    },
    (e) => {
      e.scan.report = { ...e.scan.report };
    },
    (e) => {
      e.scan.report.rounds[0].stage = '2-3';
    },
    (e) => {
      e.scan.report.rounds[0].flags.push('scouting');
    },
    (e) => {
      e.evidence.start = 120000;
    },
  ]) {
    const { env } = fixture();
    change(env);
    await env.actions.compareReplay();
    assert.equal(env.actions.reviewed, undefined);
    assert.equal(env.evidence.start, null);
  }
});

test('another fixed study is protected across cancellation and a failed reproduction', async () => {
  const { env, events, sample } = fixture();
  env.state.metrics = { label: 'old', runs: 100 };
  env.evidence.dirty = true;
  env.evidence.duration = '9.9';
  await env.actions.compareReplay();
  assert.deepEqual(events, []);
  assert.equal(env.evidence.duration, '9.9');
  sample.mean_duration_ms++;
  await assert.rejects(env.confirm(), /不一致/);
  assert.equal(env.evidence.duration, '9.9');
  assert.equal(env.state.metrics.runs, 100);
  assert.equal(env.state.page, 'replay');
  sample.mean_duration_ms--;
  await env.confirm();
  assert.equal(env.state.metrics.runs, 1);
  assert.equal(env.evidence.duration, '');
});
