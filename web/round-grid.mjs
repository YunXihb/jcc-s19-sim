// Geometry and time only. No API, editor state, forecast, outcome or scoreboard
// is available to the visual tracker. The browser injects the same Vision used by the CLI.
export const RoundGrid = (() => {
  const activeStage = (stage) => /^[2-8]-[12356]$/.test(stage);
  const teams = ['board', 'opponent'];
  const visible = (bar) => Number.isFinite(bar.fill) && bar.fill > 0 && bar.fill <= 1;
  const keyOf = (p) => p.side + '/' + p.at;

  // The coarse scan can be almost a full sample late. Search only between
  // adjacent samples bracketing a visible change, without choosing a prettier
  // lineup. A hidden clock or an inconsistent ending keeps the coarse bounds.
  async function refineBounds(frames, round, read) {
    const first = frames.findIndex((f) => f.time === round.start);
    const last = frames.findIndex((f) => f.time === round.end);
    const boundary = async (index, predicate) => {
      let low = frames[index - 1],
        high = frames[index];
      if (
        !low ||
        !high ||
        predicate(low) !== false ||
        predicate(high) !== true ||
        high.time - low.time > 1001
      )
        return null;
      while (high.time - low.time > 24) {
        const t = Math.floor((high.time + low.time) / 2);
        const frame = await read(t);
        if (frame?.time !== t) return null;
        const next = predicate(frame);
        if (next == null) return null;
        if (next) high = frame;
        else low = frame;
      }
      return high === frames[index] ? null : high;
    };
    if (round.flags.some((k) => k === 'hidden_start' || k === 'scouting')) return null;
    const opening = await boundary(first, (f) => (f.clock?.fill ?? 0) >= 0.88);
    const ending =
      round.outcome && round.end != null && round.end_range_ms?.[0] === frames[last - 1]?.time
        ? await boundary(last, (f) => {
            const seen = teams.filter((side) => f.bars.some((b) => b.side === side && b.fill >= 0.1));
            return seen.length === 2 ? false : seen.length === 1 && seen[0] === round.outcome ? true : null;
          })
        : null;
    const start = opening?.time ?? round.start;
    const end = ending?.time ?? round.end;
    return {
      round: { ...round, start, end, duration_ms: round.duration_ms == null ? null : end - start },
      extra: [opening, ending].filter(Boolean),
    };
  }

  // Choose only the sampled start. Never borrow a cleaner, later picture when
  // the clock, the camera or the opening is hidden.
  function firstFrame(start, frames) {
    const frame = frames.find((f) => f.time === start);
    if (!frame) return null;
    const bars = frame.bars.filter((b) => visible(b) && b.fill > 0.65);
    const middle = teams.map((side) => {
      const group = bars.filter((b) => b.side === side);
      return group.reduce((s, b) => s + b.y, 0) / group.length;
    });
    if (!(middle[0] > middle[1])) return null;
    return {
      time: start,
      stage: frame.stage,
      bars,
      clock: frame.clock,
      width: frame.width,
      height: frame.height,
    };
  }

  // A strict allowlist also strips timed items and any extra fields on a
  // serialized detection. Slot counts alone cannot resolve equipment.
  function requestOf(points, { round, profile, seed }) {
    if (!activeStage(round)) throw Error('请确认开局回合');
    const req = { profile, seed, round, star: 1, board: [], opponent: [] };
    const occupied = new Set();
    for (const [i, p] of points.entries()) {
      const label = '第 ' + (i + 1) + ' 枚棋子';
      if (!teams.includes(p.side) || !/^[A-D][1-7]$/.test(p.at)) throw Error('请核对' + label + '的格子');
      if (occupied.has(keyOf(p))) throw Error('同一方的 ' + p.at + ' 重复，请核对站位');
      occupied.add(keyOf(p));
      if (!Number.isInteger(p.hero) || p.hero < 1 || ![1, 2, 3].includes(p.star))
        throw Error('请补全' + label + '的名字与星级');
      const items = (p.items || []).filter(Boolean);
      if (items.length < p.slots && !p.gearChecked) throw Error('请核对' + label + '的装备');
      if (items.length > 3 || items.some((id) => !Number.isInteger(id) || id < 1))
        throw Error('请核对' + label + '的装备');
      req[p.side].push({ hero: p.hero, star: p.star, at: p.at, items });
    }
    if (teams.some((s) => !req[s].length)) throw Error('请先补齐双方棋子');
    return req;
  }

  function reviewField(p, points) {
    if (!p.at || points.some((q) => p !== q && keyOf(p) === keyOf(q))) return 'at';
    if (!p.hero) return 'hero';
    if (!p.star) return 'star';
    if (!p.gearChecked && p.items.filter(Boolean).length < p.slots) {
      for (let i = 0; i < 3; i++) if (!p.items[i]) return 'item' + i;
    }
    return null;
  }
  function missing(points) {
    return points.filter((p) => reviewField(p, points)).length;
  }

  // Shared by the local video route and the offline coverage check. Recognition
  // is intentionally allowed to abstain. User-provided labels take priority.
  function suggestOpening(bar, point, vision, palette, heroes, items) {
    const unit = vision.identity(
      bar.keys?.unit,
      palette.unit.filter((e) => e.star === bar.star),
      0.22
    );
    const p = { ...point };
    if (!p.hero && unit && heroes.has(unit.id)) {
      p.hero = unit.id;
      p.reference = true;
      p.suggestion = '与已标注开局的颜色接近，请核对';
    }
    p.items = Array.from({ length: bar.slots || 0 }, (_, i) => {
      if (point.items[i]) return point.items[i];
      const gear = vision.identity(bar.keys?.gear?.[i], palette.gear, 0.17);
      if (!gear || !items.has(gear.id)) return null;
      p.reference = true;
      return gear.id;
    });
    return p;
  }

  // Save only motion observations for the visible round. In particular, no
  // appearance keys or inferred labels from later frames enter the opening.
  function motionBars(bars) {
    return bars.filter(visible).map(({ side, star, fill, x, y, width, slots, mana_fill }) => ({
      side,
      star,
      fill,
      x,
      y,
      width,
      slots,
      ...(mana_fill != null ? { mana_fill } : {}),
    }));
  }
  function measurements(frames, start, stop, step) {
    const first = firstFrame(start, frames);
    const samples = frames
      .filter((f) => f.time > start && f.time <= stop)
      .map((f) => ({
        ms: f.time - start,
        bars: f.stage && first?.stage && f.stage !== first.stage ? [] : motionBars(f.bars),
      }));
    return { first, samples, step, duration: stop - start };
  }

  // The scan starts at movie time zero, but the battle can begin between its
  // samples. Re-read on the battle clock so 12 s means start + 12000 ms on
  // both boards. Never relabel the closest old picture as an exact match.
  async function alignedMotion(frames, bounds, nextStart, fps, read, progress) {
    if (!bounds || !(fps >= 1 && fps <= 4)) return null;
    const { start, end, end_range_ms: range } = bounds.round;
    const stop = Math.min(
      end ?? range?.[0] ?? start + 45000,
      nextStart == null ? Infinity : nextStart - 1,
      frames.at(-1)?.time ?? start
    );
    if (stop < start) return null;
    const known = new Map(frames.filter((f) => f.time >= start && f.time <= stop).map((f) => [f.time, f]));
    for (const f of bounds.extra) known.set(f.time, f);
    const first = known.get(start);
    if (!first || !firstFrame(start, [first])) return null;
    const observed = [first];
    const count = Math.ceil(((stop - start) * fps) / 1000);
    for (let i = 1; i <= count; i++) {
      // Round absolute offsets independently, including for 3 fps.
      const t = Math.min(stop, start + Math.round((i * 1000) / fps));
      if (t === observed.at(-1).time) break;
      const frame = known.get(t) ?? (await read(t));
      observed.push(frame?.time === t ? frame : { time: t, bars: [] });
      progress?.(i, count);
    }
    return measurements(observed, start, stop, 1000 / fps);
  }

  // Canonical board indices use odd rows shifted to the right. Distance
  // only filters a measured probe, never supplies a missing position.
  function hexDistance(a, b) {
    const r1 = Math.floor(a / 7),
      r2 = Math.floor(b / 7);
    const dr = r2 - r1;
    const dq = (b % 7) - Math.floor(r2 / 2) - ((a % 7) - Math.floor(r1 / 2));
    return Math.max(Math.abs(dr), Math.abs(dq), Math.abs(dq + dr));
  }
  function track(measurement, points, tiles, vision) {
    const { first, samples, step } = measurement;
    if (!first) return [];
    const normalize = (bar) => vision.boardPoint(bar, first.width, first.clock, first.height);
    // Mid-fight clips may already have crossed the center line. Only the
    // observation-only clip reader supplies a measured full-board start cell.
    const toCell = (p) =>
      measurement.partial ? p.startCell : tiles.find((t) => t.side === p.side && t.at === p.at)?.cell;
    const tracks = [],
      initial = [];
    for (const [id, p] of points.entries()) {
      const cell = toCell(p);
      if (cell == null) continue;
      const barIndex = first.bars.findIndex((b) => b.side === p.side && b.x === p.x && b.y === p.y);
      initial.push({
        id,
        cell,
        side: p.side,
        star: p.star,
        barIndex,
        fill: p.fill ?? null,
        uncertain: !!p.uncertain,
      });
      if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) continue;
      const pos = normalize(p);
      tracks.push({
        id,
        side: p.side,
        star: p.star,
        prev: pos,
        slots: p.slots,
        last: 0,
        offset: vision.barOffset(pos, cell),
      });
    }
    const uniqueCells = (pieces) => {
      const cells = new Set(),
        collisions = new Set();
      for (const p of pieces) {
        if (cells.has(p.cell)) collisions.add(p.cell);
        cells.add(p.cell);
      }
      // Overlaps have no reliable owner. Never move a bar to a nearby empty hex.
      return pieces.filter((p) => !collisions.has(p.cell));
    };
    const frames = [{ ms: 0, units: uniqueCells(initial), detected: first.bars.length }];
    const extras = [];
    const readings = measurement.extras?.length
      ? [...samples, ...measurement.extras].sort((a, b) => a.ms - b.ms)
      : samples;
    for (const { ms, bars, targetMs } of readings) {
      const units = [];
      const positions = bars.map(normalize);
      const spatial = [];
      for (const [i, b] of bars.entries()) {
        for (const t of tracks) {
          if (b.side !== t.side) continue;
          const dt = ms - t.last;
          if (dt > Math.max(1800, step * 2.1)) continue;
          const distance = (p) => Math.hypot((t.prev.x - p.x) / 90, (t.prev.y - p.y) / 60);
          let position = positions[i];
          let dist = distance(position);
          // The same overlay can look like a star and an item icon. Test
          // the unchanged HUD height for an anonymous rank conflict only.
          // Never rewrite measured slots or use this for a normal move.
          if (t.star !== b.star && !!t.slots !== !!b.slots) {
            const original = normalize({ ...b, slots: t.slots });
            if (distance(original) < dist) {
              position = original;
              dist = distance(original);
            }
          }
          if (dist > 0.6 + (3.3 * dt) / 1000) continue;
          spatial.push({ i, t, dist, position });
        }
      }
      const unique = (c, options) =>
        !options.some((o) => o !== c && (o.i === c.i || o.t === c.t) && o.dist < c.dist + 0.19);
      // A damaged rank plate must not hand a stationary piece's HP to a
      // distant teammate. Reserve this reading as anonymous until a future
      // independent observation confirms the original instance on that hex.
      const hints = new Map(),
        held = new Set();
      for (const c of spatial) {
        if (c.t.star === bars[c.i].star || c.dist > 0.32 || ms - c.t.last > 1001) continue;
        if (!unique(c, spatial)) continue;
        hints.set(c.i, c);
        held.add(c.t);
      }
      const costs = spatial.filter(({ i, t }) => !hints.has(i) && !held.has(t) && bars[i].star === t.star);
      // Require a unique mutual nearest match. Ambiguous same-star neighbors,
      // new summons and long gaps may still be visible as anonymous readings.
      const used = new Set();
      for (const c of costs) {
        if (!unique(c, costs)) continue;
        const { i, t } = c;
        const landing = vision.combatCell(positions[i], t.offset);
        if (!landing) continue;
        used.add(i);
        // A supplemental observation is independent of the regular track.
        // It cannot change later assignments or act as a recovery endpoint.
        if (targetMs == null) {
          t.prev = positions[i];
          t.slots = bars[i].slots;
          t.last = ms;
        }
        units.push({ id: t.id, ...landing, side: t.side, star: t.star, fill: bars[i].fill, barIndex: i });
      }
      for (const [i, b] of bars.entries()) {
        if (used.has(i)) continue;
        const hint = hints.get(i);
        const landing = vision.combatCell(hint?.position ?? positions[i], hint?.t.offset);
        if (landing)
          units.push({
            id: null,
            barIndex: i,
            ...(hint ? { nearId: hint.t.id } : {}),
            cell: landing.cell,
            side: b.side,
            star: b.star,
            fill: b.fill,
            uncertain: true,
          });
      }
      const frame = { ms, units: uniqueCells(units), detected: bars.length };
      if (targetMs == null) frames.push(frame);
      else extras.push({ ...frame, targetMs, supplemental: true });
    }
    const resolved = resolveGaps(frames, step);
    if (!measurement.lanes?.length && !extras.length) return resolved;
    const byTime = new Map(resolved.map((f) => [f.ms, f]));
    for (const lane of measurement.lanes || []) {
      const u = byTime.get(lane.ms)?.units.find((p) => p.cell === lane.cell && p.side === lane.side);
      if (u?.recovery !== 'occlusion' || u.star !== lane.star || !visible(lane)) continue;
      if (u.between.some((ms, i) => ms !== lane.between[i])) continue;
      u.hpSource = 'lane';
      u.fill = lane.fill;
      u.manaFill = lane.manaFill;
    }
    for (const f of extras) {
      const base = byTime.get(f.targetMs);
      if (!base || byTime.has(f.ms) || f.detected !== f.units.length) continue;
      const same = (p) => f.units.some((u) => u.id === p.id && u.cell === p.cell && !u.uncertain);
      // Add only useful observations. A probe cannot trade another lost
      // piece for the one we wanted, introduce a collision, or change views.
      const moving = base.transitions?.length;
      if (
        moving &&
        !base.transitions.every(({ id, from, to, between }) => {
          const u = f.units.find((p) => p.id === id && !p.uncertain);
          return (
            u &&
            f.ms > between[0] &&
            f.ms < between[1] &&
            hexDistance(from, u.cell) + hexDistance(u.cell, to) === hexDistance(from, to)
          );
        })
      )
        continue;
      if (!moving && !base.units.some((p) => p.recovery && same(p))) continue;
      if (!base.units.some((p) => p.id != null && !p.uncertain && same(p))) continue;
      if (!base.units.every((p) => p.id == null || f.units.some((u) => u.id === p.id))) continue;
      resolved.push(f);
    }
    return resolved.sort((a, b) => a.ms - b.ms);
  }

  // Offline second pass. Endpoints, witnesses and conflicts always come from
  // the original observations. A repaired gap must never justify another one.
  function resolveGaps(frames, step) {
    const output = frames.map((f) => ({ ...f, units: f.units.slice() }));
    const last = new Map();
    const reliable = (p) => p.id != null && !p.uncertain && visible(p);
    const same = (a, b) =>
      a.id === b.id && a.cell === b.cell && a.side === b.side && a.star === b.star && reliable(b);
    for (const [end, after] of frames.entries()) {
      for (const to of after.units) {
        if (!reliable(to)) continue;
        const start = last.get(to.id);
        last.set(to.id, end);
        if (start == null || end === start + 1) continue;
        const before = frames[start];
        const span = after.ms - before.ms;
        // At most one second of missing samples, at most 1.5 s between
        // anchors. Do not bridge a skipped sample or a change of scene.
        if (span > Math.min(1500, 1000 + step) + 1) continue;
        const from = before.units.find((u) => u.id === to.id && reliable(u));
        if (!from || from.side !== to.side || from.star !== to.star) continue;
        const window = frames.slice(start, end + 1);
        if (
          window.some((f, i) => {
            const dt = i && f.ms - window[i - 1].ms;
            return !f.units.length || f.units.length !== f.detected || (i && (dt <= 0 || dt > step + 1));
          })
        )
          continue;
        // Another independently tracked piece must stay on its own hex
        // throughout. Neither predictions nor end-of-round labels are used.
        if (
          !before.units.some(
            (w) => w.id !== to.id && reliable(w) && window.every((f) => f.units.some((u) => same(w, u)))
          )
        )
          continue;
        const gap = window.slice(1, -1);
        if (from.cell !== to.cell) {
          // Endpoints establish the instance only. Never snap a moving unit
          // onto either cell, even when a third unit occupies one endpoint.
          if (
            gap.some(
              (f) =>
                f.detected >= Math.max(before.detected, after.detected) ||
                f.units.some((p) => p.id === to.id || (p.id == null && p.side === to.side))
            )
          )
            continue;
          for (let j = start + 1; j < end; j++) {
            (output[j].transitions ??= []).push({
              id: to.id,
              from: from.cell,
              to: to.cell,
              between: [before.ms, after.ms],
            });
          }
          continue;
        }
        if (
          gap.some((f) => {
            if (
              f.units.some(
                (u) =>
                  u.id === to.id ||
                  (u.id == null &&
                    u.side === to.side &&
                    u.cell !== to.cell &&
                    (u.nearId == null || u.nearId === to.id))
              )
            )
              return true;
            const occupant = f.units.find((u) => u.cell === to.cell);
            if (!occupant) return f.detected >= Math.max(before.detected, after.detected);
            // An unresolved same-star tie must stay unresolved.
            return (
              occupant.id != null ||
              occupant.side !== to.side ||
              occupant.star === to.star ||
              occupant.nearId !== to.id
            );
          })
        )
          continue;
        for (const [index, f] of gap.entries()) {
          const units = output[start + 1 + index].units;
          const i = f.units.findIndex((u) => u.cell === to.cell);
          const recovered = {
            id: to.id,
            cell: to.cell,
            side: to.side,
            star: to.star,
            uncertain: true,
            between: [before.ms, after.ms],
          };
          if (i < 0) units.push({ ...recovered, recovery: 'occlusion', fill: null });
          else
            units[i] = {
              ...recovered,
              recovery: 'identity',
              measuredStar: f.units[i].star,
              barIndex: f.units[i].barIndex,
              fill: f.units[i].fill,
            };
        }
      }
    }
    return output;
  }

  // Re-read only local gaps after the regular scan. Do not pass identities,
  // previous HP or results to the pixel reader. The original samples are kept.
  async function refineMotion(motion, tiles, vision, read, { signal, progress, budget = 36 } = {}) {
    signal?.throwIfAborted();
    if (!motion?.first || motion.review || budget <= 0) return motion;
    const { first, samples, step } = motion;
    const frames = track(motion, first.bars, tiles, vision);
    const byTime = new Map(frames.map((f) => [f.ms, f]));
    const barsAt = new Map(samples.map((f) => [f.ms, f.bars]));
    barsAt.set(0, first.bars);
    const jobs = [];
    for (const [i, f] of frames.entries()) {
      const gaps = f.units.filter((u) => u.recovery);
      if (!gaps.length && !f.transitions?.length) continue;
      const crops = [];
      for (const u of gaps) {
        if (u.recovery !== 'occlusion') continue;
        const [a, b] = u.between.map((ms) => {
          const index = byTime.get(ms).units.find((p) => p.id === u.id).barIndex;
          return barsAt.get(ms)?.[index];
        });
        if (!a || !b || a.slots !== b.slots || Math.abs(a.width - b.width) > 1) continue;
        if (Math.abs(a.x - b.x) > 2 || Math.abs(a.y - b.y) > 2) continue;
        const mid = (key) => Math.round((a[key] + b[key]) / 2);
        const hint = { x: mid('x'), y: mid('y'), width: mid('width'), side: u.side };
        crops.push({ u, hint });
      }
      if (crops.length) jobs.push({ ms: f.ms, crops, priority: 0 });
      const offset = Math.min(125, Math.round(step / 3));
      for (const ms of [f.ms - offset, f.ms + offset]) {
        if (ms <= frames[i - 1].ms || ms >= frames[i + 1].ms) continue;
        const priority = gaps.some((p) => p.recovery === 'occlusion') || f.transitions?.length ? 1 : 2;
        jobs.push({ ms, targetMs: f.ms, priority });
      }
    }
    if (!jobs.length) return motion;
    const queue = jobs
      .sort((a, b) => a.priority - b.priority)
      .slice(0, Math.min(36, budget))
      .sort((a, b) => a.ms - b.ms);
    const lanes = [],
      extras = [];
    const review = { requested: 0, failed: 0, skipped: jobs.length - queue.length };
    for (const [i, job] of queue.entries()) {
      signal?.throwIfAborted();
      const time = first.time + job.ms;
      let f;
      review.requested++;
      try {
        f = await read(time, job.crops?.map((c) => c.hint) || []);
      } catch (error) {
        signal?.throwIfAborted();
        if (error.name === 'AbortError') throw error;
        // Optional rereads cannot discard a successfully scanned round.
        review.failed++;
        review.skipped += queue.length - i - 1;
        break;
      }
      signal?.throwIfAborted();
      progress?.(i + 1, queue.length);
      if (
        f?.time !== time ||
        !f.bars?.length ||
        (f.stage && first.stage && f.stage !== first.stage) ||
        (f.width && first.width !== f.width) ||
        (f.height && first.height !== f.height)
      ) {
        review.failed++;
        continue;
      }
      if (!job.crops) {
        const bars = motionBars(f.bars);
        if (bars.length) extras.push({ ms: job.ms, targetMs: job.targetMs, bars });
        continue;
      }
      // Re-seeking can decode a different picture. Require another
      // independently recognized bar at the original pixel coordinates.
      const witness = byTime.get(job.ms).units.some((u) => {
        if (u.uncertain || u.id == null) return false;
        const b = barsAt.get(job.ms)[u.barIndex];
        return f.bars.some(
          (p) =>
            p.side === b.side &&
            p.star === b.star &&
            Math.abs(p.x - b.x) <= 2 &&
            Math.abs(p.y - b.y) <= 2 &&
            visible(p)
        );
      });
      if (!witness) {
        review.failed++;
        continue;
      }
      for (const [j, { u }] of job.crops.entries()) {
        const fill = f.fills?.[j];
        if (!visible({ fill })) continue;
        const { cell, side, star, between } = u;
        const manaFill = f.manaFills?.[j];
        lanes.push({ ms: job.ms, cell, side, star, between, fill, ...(manaFill != null ? { manaFill } : {}) });
      }
    }
    return { ...motion, lanes, extras, review };
  }

  function readAt(frames, ms, step) {
    const last = frames.findLast((f) => f.ms <= ms);
    return last && ms - last.ms < step + 1 ? last : null;
  }
  // Actor ids are assigned by the engine in side order. Match each starting
  // instance by its own cell, never by hero name or final damage.
  function actorIds(points, opening) {
    return points.map((p) => opening[p.side].find((m) => m.at === p.at && m.id === p.hero)?.actor ?? null);
  }
  // This is a read-only comparison after both timelines have been built.
  // Ignore single-frame jitter, ambiguous positions and unobserved deaths.
  function firstSeparation(frames, ids, prediction, step) {
    const { tick_ms } = prediction.opening;
    let previous = new Map();
    for (const f of frames) {
      if (f.ms > prediction.duration_ms) break;
      if (f.supplemental) continue;
      const predicted = prediction.replay.frames[Math.floor(f.ms / tick_ms)]?.actors;
      const current = new Map();
      for (const p of f.units) {
        if (p.uncertain || p.id == null || ids[p.id] == null) continue;
        const actor = predicted?.[ids[p.id]];
        if (!actor || actor.hp <= 0 || actor.cell === p.cell) continue;
        const last = previous.get(p.id);
        if (last != null && f.ms - last <= step + 1) return { ms: last, id: p.id };
        current.set(p.id, f.ms);
      }
      previous = current;
    }
    return null;
  }
  return {
    firstFrame,
    measurements,
    alignedMotion,
    refineMotion,
    requestOf,
    reviewField,
    missing,
    suggestOpening,
    track,
    readAt,
    actorIds,
    activeStage,
    firstSeparation,
    refineBounds,
  };
})();
