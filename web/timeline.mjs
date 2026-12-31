// Simulation snapshots stay on integer ticks. Video timestamps are absolute
// milliseconds. Whichever finishes first holds its last frame without stretching.
export function playbackTimeline(tickMs, lastFrame, reference = null) {
  const simEnd = tickMs * lastFrame;
  const start = reference?.start ?? 0;
  const measured = reference?.duration ?? simEnd;
  const videoEnd = reference ? Math.min(measured, Math.max(0, reference.available)) : 0;
  const end = Math.max(simEnd, videoEnd);
  const last = Math.ceil(end / tickMs);
  function position(tick) {
    const cursor = Math.max(0, Math.min(last, Math.round(tick)));
    const elapsed = Math.min(end, cursor * tickMs);
    return {
      cursor,
      frame: Math.min(cursor, lastFrame),
      elapsed,
      videoMs: reference ? start + Math.min(elapsed, videoEnd) : null,
    };
  }
  function fromVideo(ms) {
    return ms < start || ms > start + videoEnd ? 0 : position((ms - start) / tickMs).cursor;
  }
  function runningTick(ms) {
    return ms >= end ? last : Math.max(0, Math.floor(ms / tickMs));
  }
  return { last, end, simEnd, videoEnd, position, fromVideo, runningTick };
}

// Deterministic same-frame event ordering adapted from HayatoKanee/tft-s19-sim viewer/web/events.js.
// Frame-derived transitions (`lock`, `release`, `death`) are marked `inferred: true`
// so callers can distinguish logged engine events from snapshot diffs.
export const EVENT_ORDER = [
  'birth',
  'equipment',
  'move',
  'lock',
  'release',
  'attack',
  'cast',
  'stun',
  'hit',
  'effect',
  'taken',
  'death',
];

const orderIndex = (kind) => {
  const idx = EVENT_ORDER.indexOf(kind);
  return idx < 0 ? EVENT_ORDER.length : idx;
};

/**
 * Build per-instance target-change events, mana series, cast indices, and
 * same-frame ordered event logs strictly keyed by actor instance index (never by name).
 */
export function indexReplayTimeline(report, actorCount) {
  const r = report.replay;
  const frames = r.frames || [];
  const lastFrame = Math.max(0, frames.length - 1);
  const count = actorCount ?? frames[0]?.actors?.length ?? report.scores?.length ?? 0;

  const bornByActor = new Array(count).fill(0);
  const summonByActor = new Map();
  for (const s of report.summons || []) {
    if (s.index >= 0 && s.index < count) {
      summonByActor.set(s.index, s);
      bornByActor[s.index] = s.born == null ? Infinity : s.born;
    }
  }

  const byActor = Array.from({ length: count }, () => []);
  const globalEvents = [];
  const byTick = frames.map(() => []);
  const launchesByTick = frames.map(() => new Set());
  const castsByTick = frames.map(() => new Set());
  const allCasts = [];
  const castsByActor = Array.from({ length: count }, () => []);

  let seq = 0;
  const pushActor = (actor, event) => {
    if (actor >= 0 && actor < count) byActor[actor].push({ ...event, seq: seq++ });
  };
  const pushGlobal = (event) => {
    globalEvents.push({ ...event, seq: seq++ });
  };

  // 1. Spawn events for summons that actually enter the fight.
  for (const s of report.summons || []) {
    if (s.born != null && s.index >= 0 && s.index < count) {
      const ev = { tick: s.born, source: s.index, kind: 'birth', key: true, inferred: false };
      pushActor(s.index, ev);
      pushGlobal(ev);
    }
  }

  // 2. Timed equipment changes.
  for (const eq of r.equipment || []) {
    const ev = { ...eq, source: eq.actor, kind: 'equipment', key: true, inferred: false };
    pushActor(eq.actor, ev);
    pushGlobal(ev);
  }

  // 3. Logged movement events.
  const loggedMoveKeys = new Set();
  for (const m of r.movements || []) {
    loggedMoveKeys.add(`${m.tick}:${m.actor}`);
    const ev = {
      tick: m.tick,
      source: m.actor,
      target: m.related ?? null,
      motion: m,
      kind: 'move',
      key: m.kind !== 'walk',
      inferred: false,
    };
    pushActor(m.actor, ev);
    pushGlobal(ev);
  }

  // 4. Logged attacks, casts, stuns, and hits.
  for (const a of r.attacks || []) {
    if (launchesByTick[a.tick]) launchesByTick[a.tick].add(a.source);
    const ev = { ...a, kind: 'attack', key: false, inferred: false };
    pushActor(a.source, ev);
    pushGlobal(ev);
  }
  for (const c of r.casts || []) {
    if (castsByTick[c.tick]) castsByTick[c.tick].add(c.source);
    allCasts.push({ tick: c.tick, source: c.source, target: c.target ?? null });
    if (c.source >= 0 && c.source < count) castsByActor[c.source].push(c.tick);
    const ev = { ...c, kind: 'cast', key: true, inferred: false };
    pushActor(c.source, ev);
    pushGlobal(ev);
  }
  for (const stun of r.stuns || []) {
    const ev = { ...stun, kind: 'stun', key: true, inferred: false };
    pushActor(stun.source, ev);
    if (stun.target != null && stun.target !== stun.source) {
      pushActor(stun.target, { ...ev, received: true });
    }
    pushGlobal(ev);
  }
  for (const hit of r.hits || []) {
    if (byTick[hit.tick]) byTick[hit.tick].push(hit);
    const outKind = hit.trigger === 'effect' ? 'effect' : 'hit';
    const outEv = { ...hit, kind: outKind, key: false, inferred: false };
    pushActor(hit.source, outEv);
    if (hit.target != null && hit.target !== hit.source) {
      pushActor(hit.target, { ...hit, kind: 'taken', key: false, inferred: false });
    }
    pushGlobal({ ...hit, kind: 'hit', key: false, inferred: false });
  }

  // 5. Frame-derived target transitions (`lock`/`release`), death, and mana/vitals series.
  // Explicitly preserve unobservable spans (pre-spawn, post-death, passive mana_cap === 0).
  const manaSeries = Array.from({ length: count }, () => []);
  const totals = Array.from({ length: count }, () => ({
    damage: 0,
    taken: 0,
    hp: 0,
    shield: 0,
    casts: 0,
  }));
  const scoresByFrame = [];

  for (let t = 0; t < frames.length; t++) {
    const f = frames[t];
    for (const hit of byTick[t]) {
      const value = hit.hp_lost + hit.absorbed;
      if (totals[hit.source]) {
        totals[hit.source].damage += value;
        totals[hit.source].hp += hit.hp_lost;
        totals[hit.source].shield += hit.absorbed;
      }
      if (totals[hit.target]) totals[hit.target].taken += value;
    }
    for (const caster of castsByTick[t]) {
      if (totals[caster]) totals[caster].casts += 1;
    }
    scoresByFrame.push(totals.map((row) => ({ ...row })));

    for (let i = 0; i < count; i++) {
      const a = f.actors[i];
      const born = bornByActor[i];
      const spawned = t >= born;
      const alive = spawned && !!a && a.hp > 0;
      const prev = t > 0 ? frames[t - 1].actors[i] : null;
      const prevAlive = t > 0 && t - 1 >= born && !!prev && prev.hp > 0;

      if (prevAlive && !alive) {
        const deathEv = { tick: t, source: i, kind: 'death', key: true, inferred: true };
        pushActor(i, deathEv);
        pushGlobal(deathEv);
      }

      if (alive) {
        const prevTarget = prevAlive ? (prev.target ?? null) : null;
        const currTarget = a.target ?? null;
        if (t === born && currTarget != null) {
          pushActor(i, {
            tick: t,
            source: i,
            target: currTarget,
            kind: 'lock',
            key: false,
            inferred: true,
          });
        } else if (prevAlive && currTarget !== prevTarget) {
          pushActor(i, {
            tick: t,
            source: i,
            target: currTarget,
            previous_target: prevTarget,
            kind: currTarget == null ? 'release' : 'lock',
            key: false,
            inferred: true,
          });
        }
        // Snapshot cell change not already logged in replay.movements (fallback safety).
        if (prevAlive && prev.cell !== a.cell && !loggedMoveKeys.has(`${t}:${i}`)) {
          pushActor(i, {
            tick: t,
            source: i,
            kind: 'move',
            cell: a.cell,
            from_cell: prev.cell,
            key: false,
            inferred: true,
          });
        }
      }

      const manaCap = a?.mana_cap ?? 0;
      const manaObservable = alive && manaCap > 0;
      manaSeries[i].push({
        tick: t,
        born: spawned,
        alive,
        cell: alive ? a.cell : null,
        hp: a?.hp ?? 0,
        max_hp: a?.max_hp ?? 0,
        shield: a?.shield ?? 0,
        mana: a?.mana ?? 0,
        mana_cap: manaCap,
        ratio: manaObservable ? Math.max(0, Math.min(1, a.mana / manaCap)) : null,
        observable: manaObservable,
        target: alive ? (a.target ?? null) : null,
      });
    }
  }

  const compare = (x, y) =>
    x.tick - y.tick || orderIndex(x.kind) - orderIndex(y.kind) || x.seq - y.seq;

  for (let i = 0; i < count; i++) {
    byActor[i].sort(compare);
    let currentTick = -1,
      slot = 0;
    for (const ev of byActor[i]) {
      if (ev.tick !== currentTick) {
        currentTick = ev.tick;
        slot = 0;
      }
      ev.frame_order = slot++;
    }
    castsByActor[i] = [...new Set(castsByActor[i])].sort((a, b) => a - b);
  }
  globalEvents.sort(compare);
  allCasts.sort((a, b) => a.tick - b.tick || a.source - b.source);

  return {
    lastFrame,
    count,
    bornByActor,
    summonByActor,
    byActor,
    globalEvents,
    byTick,
    launchesByTick,
    castsByTick,
    allCasts,
    castsByActor,
    manaSeries,
    scoresByFrame,
  };
}

/**
 * Filter a unit's (or global) event list using PoroSight's semantic categories.
 */
export function filterActorEvents(events, filter = 'all') {
  switch (filter) {
    case 'all':
      return events;
    case 'key':
      return events.filter((e) => e.key);
    case 'cast':
      return events.filter((e) => e.kind === 'cast' || (e.kind === 'hit' && e.trigger === 'cast'));
    case 'attack':
      return events.filter((e) => e.kind === 'attack' || (e.kind === 'hit' && e.trigger === 'attack'));
    case 'damage':
      return events.filter((e) => e.kind === 'hit' || e.kind === 'effect');
    case 'taken':
      return events.filter((e) => e.kind === 'taken' || e.kind === 'death');
    case 'aim':
      return events.filter((e) => ['lock', 'release', 'move', 'birth', 'death'].includes(e.kind));
    case 'equipment':
      return events.filter((e) => e.kind === 'equipment');
    case 'stun':
      return events.filter((e) => e.kind === 'stun');
    default:
      return events.filter((e) => e.kind === filter);
  }
}

/**
 * Jump to the next or previous cast tick.
 * - `mode === 'actor'`: strictly uses the selected actor instance's own casts
 *   (never switches to another actor or a duplicate champion with the same name).
 * - `mode === 'all'`: jumps to the next/previous cast across the whole board.
 */
export function stepCast(index, cursor, direction, { mode = 'actor', actor = 0 } = {}) {
  const forward = direction > 0;
  if (mode === 'actor') {
    const ticks = index.castsByActor[actor] || [];
    const tick = forward ? ticks.find((t) => t > cursor) : ticks.findLast((t) => t < cursor);
    return tick === undefined ? null : { tick, actor };
  }
  const hit = forward
    ? index.allCasts.find((c) => c.tick > cursor)
    : index.allCasts.findLast((c) => c.tick < cursor);
  return hit ? { tick: hit.tick, actor: hit.source } : null;
}

/**
 * Canonical per-instance state at a given discrete frame. Used both by UI rendering
 * and by tests asserting jump vs sequential playback equivalence.
 */
export function actorFrameState(index, actor, frame) {
  const clamped = Math.max(0, Math.min(index.lastFrame, Math.round(frame)));
  const point = index.manaSeries[actor]?.[clamped] || null;
  const eventsAtTick = (index.byActor[actor] || []).filter((e) => e.tick === clamped);
  const scores = index.scoresByFrame[clamped]?.[actor] || {
    damage: 0,
    taken: 0,
    hp: 0,
    shield: 0,
    casts: 0,
  };
  return {
    actor,
    frame: clamped,
    point,
    scores,
    eventsAtTick,
  };
}
