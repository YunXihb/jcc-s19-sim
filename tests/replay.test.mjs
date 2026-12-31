import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { ReplayFile } from '../web/replay.mjs';
const root = fileURLToPath(new URL('../', import.meta.url));
const catalog = JSON.parse(readFileSync(root + 'data/catalog.json'));
const load = (path) => readFileSync(root + path, 'utf8');
const validate = (r) => ReplayFile.validate(r, catalog);
function record() {
  const members = ['board', 'opponent'].map((side, i) => ({
    side,
    actor: i,
    id: 1554,
    key: 4,
    at: 'A1',
    cell: i ? 27 : 28,
    name: '凯南',
    items: [],
    star: 1,
  }));
  const request = {
    seed: 0,
    profile: 'tft-19.1c',
    round: '3-2',
    star: 1,
    board: [{ hero: 1554, at: 'A1' }],
    opponent: [{ hero: '凯南', at: 'A1' }],
  };
  const opening = {
    schema: 'jcc-s19-sim/1',
    version: '0.0.7',
    upstream: 'previous',
    columns: 7,
    rows_per_side: 4,
    tick_ms: 250,
    max_ticks: 10,
    request,
    board: [members[0]],
    opponent: [members[1]],
    assumptions: [],
  };
  const frames = [0, 1].map((tick) => ({
    tick,
    actors: members.map((m, i) => ({
      cell: m.cell,
      hp: i && tick ? 0 : 100,
      max_hp: 100,
      mana: 0,
      mana_cap: 40,
      shield: 0,
      target: 1 - i,
      action: 'idle',
      hp_damage: !i && tick ? 100 : 0,
      absorbed: 0,
    })),
  }));
  const scores = members.map(({ side, actor: i, name }) => ({
    actor: i,
    name,
    side,
    hp: i ? 0 : 100,
    damage: i ? 0 : 100,
    hp_damage: i ? 0 : 100,
    shield_damage: 0,
    taken_hp: i ? 100 : 0,
    absorbed: 0,
    overkill: 0,
    casts: i ? 0 : 1,
    first_cast_ms: i ? null : 0,
  }));
  const hits = [
    {
      launched: 0,
      tick: 1,
      source: 0,
      target: 1,
      trigger: 'cast',
      school: 'magic',
      hp_lost: 100,
      absorbed: 0,
      overkill: 0,
      before_defense: 100,
      after_defense: 100,
      effective_resistance: 0,
    },
  ];
  return {
    opening,
    seed: 0,
    duration_ms: 250,
    outcome: 'board',
    scores,
    summons: [],
    replay: {
      frames,
      stuns: [],
      movements: [],
      casts: [{ tick: 0, source: 0, target: null }],
      attacks: [],
      hits,
    },
  };
}

test('older compatible report without equipment stays immutable and uses its recorded clock', () => {
  const old = record(),
    snapshot = structuredClone(old);
  assert(ReplayFile.looksLike(old));
  assert(!ReplayFile.looksLike(old.opening.request));
  assert(!ReplayFile.looksLike({ request: old.opening.request, actual: { outcome: 'board' } }));
  assert.equal(validate(old), old);
  assert.deepEqual(old, snapshot);
  const fresh = record();
  fresh.opening.version = 'new';
  assert.equal(ReplayFile.difference(old, fresh), null);
  fresh.replay.frames[1].actors[1].mana = 9;
  assert.deepEqual(ReplayFile.difference(old, fresh), { reason: 'frame', tick: 1, actor: 1, field: 'mana' });
  fresh.opening.tick_ms = 100;
  fresh.duration_ms = 100;
  assert.equal(ReplayFile.difference(old, validate(fresh)).reason, 'clock');
});

test('invalid clocks, cells, indices, events and totals never become a playable record', () => {
  for (const [change, message] of [
    [(r) => delete r.replay, /逐帧/],
    [(r) => (r.opening.schema = 'other'), /版本/],
    [(r) => (r.opening.board[0].cell = 27), /坐标/],
    [(r) => (r.opening.request.board[0].hero = 1556), /请求/],
    [(r) => (r.opening.request.board[0].star = 3), /星级/],
    [(r) => (r.opening.request.board[0].items = [1001]), /装备/],
    [(r) => (r.opening.request.seed = 4), /种子/],
    [(r) => (r.opening.opponent[0].items = [999999]), /装备/],
    [(r) => (r.duration_ms = 500), /时长/],
    [(r) => (r.replay.frames[1].tick = 2), /时间/],
    [(r) => r.replay.frames[1].actors.pop(), /数量/],
    [(r) => (r.replay.frames[1].actors[0].target = 7), /索敌/],
    [(r) => (r.replay.frames[1].actors[0].action = '<img>'), /状态/],
    [(r) => (r.replay.frames[1].actors[0].hp = 500), /血量/],
    [(r) => (r.replay.frames[0].actors[0].hp_damage = 1), /逐笔/],
    [(r) => (r.replay.frames[0].actors[0].cell = -1), /格位/],
    [(r) => (r.replay.frames[0].actors[0].cell = 53), /首帧/],
    [(r) => r.replay.movements.push({ tick: 0, actor: 0, kind: 'walk', from: 3, to: 56 }), /位移/],
    [(r) => (r.replay.equipment = [{ tick: 0, actor: 2, item: 1001 }]), /装备变更/],
    [(r) => r.replay.stuns.push({ tick: 1, source: 0, target: 1, until_tick: 0 }), /控制/],
    [(r) => (r.replay.hits[0].tick = 2), /时间/],
    [(r) => (r.replay.hits[0].launched = 2), /命中/],
    [(r) => (r.replay.hits[0].source = -1), /来源/],
    [(r) => (r.replay.hits[0].hp_lost = 10), /逐笔/],
    [(r) => (r.scores[0].first_cast_ms = 250), /逐笔/],
    [(r) => (r.scores[0].hp = 5), /余血/],
    [(r) => (r.outcome = 'opponent'), /胜负/],
    [(r) => r.summons.push({ index: 2 }), /数量/],
  ]) {
    const r = record();
    change(r);
    assert.throws(() => validate(r), message);
  }
});
test('unborn summons are reserved in every frame and cannot acquire health before birth', () => {
  const r = record();
  r.summons.push({ index: 2, side: 0, kind: 'copy', born: null, cell: null });
  r.scores.push({ ...r.scores[1], actor: 2, name: 'copy', side: 'board', taken_hp: 0 });
  for (const f of r.replay.frames) f.actors.push({ ...f.actors[1], cell: 32, target: null, hp: 0 });
  assert(validate(r));
  r.replay.frames[0].actors[2].hp = 1;
  assert.throws(() => validate(r), /登场/);
});
test('reading and switching back to a stored report never call a simulation API. Recompute explicitly once', async () => {
  const file = record(),
    next = record(),
    editor = { seed: 789, profile: 'jcc-19.4' },
    calls = [];
  next.opening.version = 'current';
  const env = {
    document: new EventTarget(),
    state: { page: 'edit', cell: 28, request: editor },
    ReplayFile,
    actions: {},
    changes: {},
    inputs: {},
    data: { catalog, version: 'test' },
    profiles: {},
    outcomes: { board: '我方胜' },
    btn: () => '',
    dialog: () => {},
    esc: String,
    secs: String,
    scan: {},
    task: (fn) => fn(),
    cancelAnimationFrame() {},
    $() {
      return null;
    },
    positionMovie() {},
    tiles: { 28: { side: 'board', at: 'A1' } },
    renderPage() {},
    resetTimeline() {},
    modal: { open: false, addEventListener() {} },
    clone: structuredClone,
    allUnits: (o) => o.board.concat(o.opponent),
    api: async (name, request) => {
      calls.push([name, request.seed]);
      return next;
    },
  };
  vm.runInNewContext(
    load('web/playback.js') +
      '\n drawPlay=()=>{};globalThis.inspectPlayer=player; globalThis.offer=offerReplayFile;',
    env
  );
  env.offer(file, 'old');
  env.actions.readReplayFile();
  assert.equal(env.state.report, file);
  assert.equal(env.state.request, editor);
  assert.equal(env.inspectPlayer.archive.original, true);
  assert.deepEqual(calls, []);
  await env.actions.recomputeFile();
  assert.equal(env.state.report, next);
  assert.equal(env.inspectPlayer.archive.original, false);
  env.actions.readReplayFile();
  assert.equal(env.state.report, file);
  assert.deepEqual(calls, [['replay', 0]]);
  const bad = record();
  bad.replay.hits[0].source = null;
  env.offer(bad, 'bad');
  env.actions.readReplayFile();
  assert.equal(env.state.report, file);
});

const exe = ['debug', 'release'].map((name) => root + 'target/' + name + '/jcc-s19-sim').find(existsSync);
test(
  'recorded CLI outputs with multiple actors, timed gear and both profiles remain readable',
  { skip: !exe },
  () => {
    for (const [scenario, profile] of [
      ['8v8', 'jcc-19.4'],
      ['2v2', 'tft-19.1c'],
      ['observed-timed', 'jcc-19.4'],
    ]) {
      const input = JSON.parse(load('examples/' + scenario + '.json'));
      delete input.version; // Old alias for profile on the 8v8 example.
      const report = JSON.parse(
        execFileSync(exe, ['replay', '-'], {
          input: JSON.stringify({ ...(input.request || input), profile }),
          maxBuffer: 12 * 1024 * 1024,
        })
      );
      assert.equal(validate(report), report);
    }
  }
);
