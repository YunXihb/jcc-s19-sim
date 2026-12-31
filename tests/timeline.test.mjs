import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import {
  EVENT_ORDER,
  actorFrameState,
  filterActorEvents,
  indexReplayTimeline,
  playbackTimeline,
  stepCast,
} from '../web/timeline.mjs';

test('unlinked playback is unchanged, including paired replays at a later tick', () => {
  const t = playbackTimeline(250, 77);
  assert.equal(t.end, 19250);
  assert.equal(t.last, 77);
  assert.deepEqual(t.position(99), { cursor: 77, frame: 77, elapsed: 19250, videoMs: null });
  assert.equal(t.position(-2).frame, 0);
  assert.equal(t.runningTick(249.99), 0);
  assert.equal(t.runningTick(250), 1);
});

test('the recording keeps its own fractional end after a shorter simulation', () => {
  const t = playbackTimeline(250, 84, { start: 48000, duration: 27333, available: 230000 });
  assert.equal(t.fromVideo(59000), 44);
  assert.equal(t.fromVideo(83100), 0);
  assert.equal(t.fromVideo(47999), 0);
  assert.equal(t.position(44).videoMs, 59000);
  assert.equal(t.last, 110);
  assert.equal(t.runningTick(27332), 109);
  assert.equal(t.runningTick(27333), 110);
  assert.deepEqual(t.position(110), { cursor: 110, frame: 84, elapsed: 27333, videoMs: 75333 });
  assert.equal(t.position(109).videoMs, 75250);
});

test('a shorter recording freezes and does not show unrelated footage', () => {
  const t = playbackTimeline(250, 88, { start: 56000, duration: 12120, available: 99999 });
  assert.equal(t.position(48).videoMs, 68000);
  assert.equal(t.position(49).videoMs, 68120);
  assert.equal(t.position(80).frame, 80);
  assert.equal(t.position(88).videoMs, 68120);
  assert.equal(t.last, 88);
  const cropped = playbackTimeline(250, 10, { start: 9230, duration: 8340, available: 750 });
  assert.equal(cropped.position(9).videoMs, 9980);
  const unknown = playbackTimeline(250, 12, { start: 30000, duration: null, available: 160000 });
  assert.equal(unknown.last, 12);
  assert.equal(unknown.position(20).videoMs, 33000);
});

function syntheticReplay() {
  // Actor 0: Ahri A (mana_cap 50, casts at tick 2 and 5)
  // Actor 1: Ahri B (duplicate same hero, casts at tick 3)
  // Actor 2: Kennen (passive, mana_cap 0 — mana series must remain unobservable)
  // Actor 3: Summon (born at tick 2, dies at tick 4)
  // Actor 4: Never-spawned summon (born: null)
  const makeActor = (cell, hp, max_hp, mana, mana_cap, target, shield = 0) => ({
    cell,
    hp,
    max_hp,
    mana,
    mana_cap,
    shield,
    target,
    action: hp > 0 ? 'idle' : 'out',
    hp_damage: 0,
    absorbed: 0,
  });
  return {
    opening: {
      tick_ms: 250,
      board: [
        { actor: 0, side: 'board', id: 4550, name: '阿狸', star: 2, at: 'D1', items: [] },
        { actor: 1, side: 'board', id: 4550, name: '阿狸', star: 2, at: 'D7', items: [] },
      ],
      opponent: [{ actor: 2, side: 'opponent', id: 1554, name: '凯南', star: 2, at: 'A4', items: [] }],
    },
    summons: [
      { index: 3, side: 'board', name: 'ghoul', born: 2 },
      { index: 4, side: 'opponent', name: 'idol', born: null },
    ],
    scores: [
      { actor: 0, side: 'board', name: '阿狸' },
      { actor: 1, side: 'board', name: '阿狸' },
      { actor: 2, side: 'opponent', name: '凯南' },
      { actor: 3, side: 'board', name: 'ghoul' },
      { actor: 4, side: 'opponent', name: 'idol' },
    ],
    replay: {
      equipment: [{ tick: 2, actor: 0, item: 1002 }],
      movements: [{ tick: 2, actor: 0, kind: 'walk', from: 'D1', to: 'C1' }],
      attacks: [{ tick: 1, source: 0, target: 2 }],
      casts: [
        { tick: 2, source: 0, target: 2 },
        { tick: 3, source: 1, target: 2 },
        { tick: 5, source: 0, target: 2 },
      ],
      stuns: [{ tick: 2, source: 0, target: 2 }],
      hits: [
        { tick: 2, launched: 2, source: 0, target: 2, trigger: 'cast', school: 'magic', hp_lost: 120, absorbed: 30, overkill: 0, before_defense: 180, effective_resistance: 20, after_defense: 150, critical: false },
        { tick: 4, launched: 4, source: 2, target: 3, trigger: 'attack', school: 'physical', hp_lost: 200, absorbed: 0, overkill: 0, before_defense: 200, effective_resistance: 0, after_defense: 200, critical: false },
      ],
      frames: [
        { tick: 0, actors: [makeActor(49, 1000, 1000, 10, 50, 2), makeActor(55, 1000, 1000, 20, 50, 2), makeActor(24, 1500, 1500, 0, 0, 0, 100), makeActor(30, 0, 200, 0, 40, null), makeActor(10, 0, 500, 0, 0, null)] },
        { tick: 1, actors: [makeActor(49, 1000, 1000, 30, 50, 2), makeActor(55, 1000, 1000, 35, 50, 2), makeActor(24, 1500, 1500, 0, 0, 1, 100), makeActor(30, 0, 200, 0, 40, null), makeActor(10, 0, 500, 0, 0, null)] },
        { tick: 2, actors: [makeActor(42, 1000, 1000, 0, 50, null), makeActor(55, 1000, 1000, 45, 50, 2), makeActor(24, 1380, 1500, 0, 0, 1, 70), makeActor(30, 200, 200, 10, 40, 2), makeActor(10, 0, 500, 0, 0, null)] },
        { tick: 3, actors: [makeActor(42, 1000, 1000, 25, 50, 2), makeActor(55, 1000, 1000, 0, 50, 2), makeActor(24, 1380, 1500, 0, 0, 3, 70), makeActor(30, 200, 200, 20, 40, 2), makeActor(10, 0, 500, 0, 0, null)] },
        { tick: 4, actors: [makeActor(42, 1000, 1000, 40, 50, 2), makeActor(55, 1000, 1000, 15, 50, 2), makeActor(24, 1380, 1500, 0, 0, 0, 70), makeActor(30, 0, 200, 0, 40, null), makeActor(10, 0, 500, 0, 0, null)] },
        { tick: 5, actors: [makeActor(42, 1000, 1000, 0, 50, 2), makeActor(55, 1000, 1000, 25, 50, 2), makeActor(24, 1380, 1500, 0, 0, 0, 70), makeActor(30, 0, 200, 0, 40, null), makeActor(10, 0, 500, 0, 0, null)] },
      ],
    },
  };
}

test('target transitions, same-frame ordering, mana series, summons and duplicate-actor cast stepping stay exact', () => {
  const report = syntheticReplay();
  const idx = indexReplayTimeline(report, 5);

  // 1. Same-frame deterministic ordering for actor 0 at tick 2:
  // equipment -> move -> release (target 2 -> null) -> cast -> stun -> hit
  const tick2 = idx.byActor[0].filter((e) => e.tick === 2);
  assert.deepEqual(
    tick2.map((e) => e.kind),
    ['equipment', 'move', 'release', 'cast', 'stun', 'hit']
  );
  assert.deepEqual(
    tick2.map((e) => e.frame_order),
    [0, 1, 2, 3, 4, 5]
  );
  assert.equal(tick2.find((e) => e.kind === 'release').inferred, true);
  assert.equal(tick2.find((e) => e.kind === 'cast').inferred, false);

  // Target re-lock at tick 3 for actor 0 (null -> 2)
  const lock3 = idx.byActor[0].find((e) => e.tick === 3 && e.kind === 'lock');
  assert.equal(lock3.target, 2);
  assert.equal(lock3.inferred, true);

  // 2. Unobservable mana boundaries:
  // Passive unit (actor 2, mana_cap 0) must never fabricate 0 ratio.
  for (const pt of idx.manaSeries[2]) {
    assert.equal(pt.observable, false);
    assert.equal(pt.ratio, null);
  }
  // Summon (actor 3, born tick 2, dies tick 4): unobservable before tick 2 and from tick 4 onward.
  assert.equal(idx.manaSeries[3][1].born, false);
  assert.equal(idx.manaSeries[3][1].observable, false);
  assert.equal(idx.manaSeries[3][2].born, true);
  assert.equal(idx.manaSeries[3][2].observable, true);
  assert.equal(idx.manaSeries[3][2].ratio, 0.25);
  assert.equal(idx.manaSeries[3][4].alive, false);
  assert.equal(idx.manaSeries[3][4].observable, false);
  assert.equal(idx.manaSeries[3][4].ratio, null);
  assert.ok(idx.byActor[3].some((e) => e.tick === 2 && e.kind === 'birth'));
  assert.ok(idx.byActor[3].some((e) => e.tick === 4 && e.kind === 'death'));
  // Never-spawned summon (actor 4): never born, never observable.
  assert.ok(idx.manaSeries[4].every((pt) => !pt.born && !pt.alive && !pt.observable));

  // 3. Duplicate champions: single-actor cast stepping for Ahri A (actor 0) MUST skip Ahri B's cast at tick 3!
  assert.deepEqual(stepCast(idx, 0, 1, { mode: 'actor', actor: 0 }), { tick: 2, actor: 0 });
  assert.deepEqual(stepCast(idx, 2, 1, { mode: 'actor', actor: 0 }), { tick: 5, actor: 0 });
  assert.equal(stepCast(idx, 5, 1, { mode: 'actor', actor: 0 }), null);
  assert.deepEqual(stepCast(idx, 5, -1, { mode: 'actor', actor: 0 }), { tick: 2, actor: 0 });
  // Ahri B (actor 1) only steps to tick 3.
  assert.deepEqual(stepCast(idx, 0, 1, { mode: 'actor', actor: 1 }), { tick: 3, actor: 1 });
  assert.equal(stepCast(idx, 3, 1, { mode: 'actor', actor: 1 }), null);
  // All-board cast mode preserves full-board stepping (2 -> 3 -> 5).
  assert.deepEqual(stepCast(idx, 0, 1, { mode: 'all', actor: 0 }), { tick: 2, actor: 0 });
  assert.deepEqual(stepCast(idx, 2, 1, { mode: 'all', actor: 0 }), { tick: 3, actor: 1 });
  assert.deepEqual(stepCast(idx, 3, 1, { mode: 'all', actor: 1 }), { tick: 5, actor: 0 });

  // 4. Semantic event filters
  assert.ok(filterActorEvents(idx.byActor[0], 'aim').every((e) => ['lock', 'release', 'move', 'birth', 'death'].includes(e.kind)));
  assert.ok(filterActorEvents(idx.byActor[2], 'taken').some((e) => e.kind === 'taken' && e.hp_lost === 120));
  assert.equal(EVENT_ORDER.indexOf('attack') < EVENT_ORDER.indexOf('cast'), true);
});

const root = new URL('../', import.meta.url).pathname;
const exe = ['release', 'debug'].map((name) => root + 'target/' + name + '/jcc-s19-sim').find(existsSync);

test(
  'direct jump and sequential playback agree on target, HP, mana, scores and events across real 8v8 replay',
  { skip: !exe },
  () => {
    const req = JSON.parse(readFileSync(root + 'examples/8v8.json', 'utf8'));
    delete req.version;
    const report = JSON.parse(
      execFileSync(exe, ['replay', '-'], {
        input: JSON.stringify(req),
        maxBuffer: 12 * 1024 * 1024,
      })
    );
    const idx = indexReplayTimeline(report);
    const tl = playbackTimeline(report.opening.tick_ms, idx.lastFrame, {
      start: 48000,
      duration: report.duration_ms + 500,
      available: 120000,
    });

    // Compare sequential frame walk vs random direct jumps for multiple actors.
    const sequential = [];
    for (let cursor = 0; cursor <= tl.last; cursor++) {
      const pos = tl.position(cursor);
      sequential.push(actorFrameState(idx, 0, pos.frame));
    }
    for (const jumpCursor of [tl.last, 0, Math.floor(tl.last / 2), 12, 3, tl.last - 1]) {
      const pos = tl.position(jumpCursor);
      const jumped = actorFrameState(idx, 0, pos.frame);
      assert.deepEqual(jumped, sequential[jumpCursor], `cursor ${jumpCursor} must match sequential playback`);
    }

    // Every actor with casts in real 8v8 steps strictly through its own casts.
    for (let actor = 0; actor < idx.count; actor++) {
      const own = idx.castsByActor[actor];
      let cur = -1;
      const visited = [];
      while (true) {
        const next = stepCast(idx, cur, 1, { mode: 'actor', actor });
        if (!next) break;
        assert.equal(next.actor, actor);
        visited.push(next.tick);
        cur = next.tick;
      }
      assert.deepEqual(visited, own);
    }
  }
);
