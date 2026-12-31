import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { RoundGrid } from '../web/round-grid.mjs';

const src = readFileSync(new URL('../web/round-view.js', import.meta.url), 'utf8');
const frames = Array.from({ length: 5 }, (_, i) => ({
  actors: [{ hp: 100 - i * 10, max_hp: 100, cell: i }],
}));

function player(movie = null) {
  const queue = new Map(),
    shown = [],
    errors = [];
  let serial = 0,
    label = '';
  const game = {
    elapsed: 0,
    r: { start: 47750 },
    motion: { duration: 1500, step: 500 },
    projected: [0, 500, 1000, 1500].map((ms) => ({ ms, units: [] })),
    prediction: { duration_ms: 1000, opening: { tick_ms: 250 }, replay: { frames }, summons: [] },
    points: [{ side: 'board' }],
    actorIds: [0],
  };
  const button = {
    getAttribute: () => label,
    setAttribute: (_, v) => {
      label = v;
    },
  };
  const ctx = {
    document: new EventTarget(),
    AbortController,
    window: { matchMedia: () => ({ matches: false }) },
    state: { page: 'actual' },
    actions: {},
    changes: {},
    inputs: {},
    RoundGrid,
    game,
    shown,
    performance: { now: () => 101.4 },
    requestAnimationFrame: (fn) => {
      queue.set(++serial, fn);
      return serial;
    },
    cancelAnimationFrame: (token) => queue.delete(token),
    $: (q) => (q === '#round-play' ? button : q === '#round-seek' ? {} : q === '#round-video' ? movie : null),
    icon: String,
    fail: (e) => errors.push(e),
    limit: (x, a, b) => Math.max(a, Math.min(b, x)),
  };
  vm.runInNewContext(
    src +
      `
    duel={rounds:[game], index:0, playing:false, speed:1, raw:!!$('#round-video')};
    drawRound=()=>{shown.push(roundSnapshot(game)); updateRoundPlay();};
    Object.assign(globalThis,{duel,pauseDuel,roundSnapshot});
    updateRoundPlay();
  `,
    ctx
  );
  const frame = (time) => {
    assert.equal(queue.size, 1, 'exactly one pending animation frame');
    const [token, fn] = queue.entries().next().value;
    queue.delete(token);
    fn(time);
  };
  return { ctx, game, frame, shown, queue, errors, label: () => label, play: ctx.actions.toggleRound };
}

test('an earlier first RAF timestamp cannot select frame -1 or stall a zero-second start', async () => {
  const p = player();
  await p.play();
  p.frame(96.5); // This refresh predates the click at performance.now() = 101.4.
  assert.equal(p.game.elapsed, 0);
  assert.equal(p.shown.at(-1).tick, 0);
  p.frame(112.5);
  assert.equal(p.game.elapsed, 16);
  assert.equal(p.label(), '暂停同步播放');
  p.frame(596.5);
  assert.equal(p.shown.at(-1).source.ms, 500);
  assert.equal(p.shown.at(-1).tick, 2);
  assert.equal(p.shown.at(-1).simulated[0].cell, 2);
  assert.deepEqual(p.errors, []);
});

test('pause, seek back, speed changes and replay after the end use a fresh animation clock', async () => {
  const p = player();
  await p.play();
  p.frame(100);
  p.frame(400);
  await p.play();
  assert.equal(p.label(), '同步播放');
  assert.equal(p.queue.size, 0);
  assert.equal(p.game.elapsed, 300);
  await p.play();
  p.frame(99);
  p.frame(95);
  p.frame(100);
  assert.equal(p.game.elapsed, 301);
  p.ctx.inputs.roundSeek({ value: '0' });
  assert.equal(p.game.elapsed, 0);
  assert.equal(p.queue.size, 0);
  p.ctx.changes.roundSpeed({ value: '2' });
  await p.play();
  p.frame(95);
  p.frame(345);
  assert.equal(p.game.elapsed, 500);
  p.frame(700);
  assert.equal(p.shown.at(-1).tick, 4);
  p.frame(1000);
  assert.equal(p.game.elapsed, 1500);
  assert.equal(p.label(), '重新同步播放');
  assert.equal(p.queue.size, 0);
  await p.play();
  assert.equal(p.game.elapsed, 0);
  p.frame(91);
  p.frame(125);
  assert.equal(p.game.elapsed, 68);
  assert.equal(p.label(), '暂停同步播放');
  p.ctx.document.hidden = true;
  p.ctx.document.dispatchEvent(new Event('visibilitychange'));
  assert.equal(p.queue.size, 0);
  assert.equal(p.label(), '同步播放');
});

test('starting, pausing and restarting raw footage ignores stale play promises and follows movie time', async () => {
  const pending = [];
  const movie = {
    isConnected: true,
    readyState: 4,
    currentTime: 0,
    ended: false,
    pause: () => {},
    play: () => new Promise((resolve) => pending.push(resolve)),
  };
  const p = player(movie);
  const first = p.play();
  assert.equal(movie.currentTime, 47.75);
  await p.play();
  const second = p.play();
  pending[0]();
  await first;
  assert.equal(p.queue.size, 0);
  pending[1]();
  await second;
  movie.currentTime = 47.73;
  p.frame(89);
  assert.equal(p.game.elapsed, 0);
  movie.currentTime = 48.25;
  p.frame(180);
  assert.equal(p.game.elapsed, 500);
  assert.equal(p.shown.at(-1).tick, 2);
  movie.currentTime = 49.45;
  p.frame(210);
  assert.equal(p.game.elapsed, 1500);
  assert.equal(p.queue.size, 0);
  assert.equal(p.label(), '重新同步播放');
});

test('render or video failures stop playback and leave a working start button', async () => {
  const movie = {
    isConnected: true,
    readyState: 4,
    currentTime: 0,
    pause: () => {},
    play: () => Promise.reject(Error('decode')),
  };
  const rejected = player(movie);
  await assert.rejects(rejected.play(), /decode/);
  assert.equal(rejected.label(), '同步播放');
  const p = player();
  await p.play();
  p.ctx.drawRound = () => {
    throw Error('render');
  };
  p.frame(99);
  assert.equal(p.label(), '同步播放');
  assert.equal(p.queue.size, 0);
  assert.equal(p.errors[0].message, 'render');
});

test('one hundred starts from exactly zero work at all four speeds without a second loop', async () => {
  const p = player();
  for (let i = 0; i < 100; i++) {
    p.ctx.inputs.roundSeek({ value: '0' });
    const speed = [0.5, 1, 2, 4][i % 4];
    p.ctx.changes.roundSpeed({ value: String(speed) });
    await p.play();
    const first = 85 + (i % 12);
    p.frame(first);
    p.frame(first + 1000 / speed);
    assert.equal(p.game.elapsed, 1000);
    assert.equal(p.shown.at(-1).tick, 4);
    assert.equal(p.shown.at(-1).source.ms, 1000);
    p.ctx.pauseDuel();
    assert.equal(p.queue.size, 0);
  }
  assert.deepEqual(p.errors, []);
});
