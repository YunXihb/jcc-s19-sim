// A numeric record of observations. Only allowlisted fields are serialized.
// There is no simulator input, actor ordering, prediction, filename or video.
export const RoundData = (() => {
  const positive = (n) => (Number.isSafeInteger(n) && n > 0 ? n : null);
  const nonnegative = (n) => (Number.isSafeInteger(n) && n >= 0 ? n : null);
  const team = (s) => (['board', 'opponent'].includes(s) ? s : null);
  const stage = (s) => (/^[1-9]-[0-9]$/.test(s) ? s : null);
  const hp = (x) => (Number.isFinite(x) && x > 0 && x <= 1 ? Math.round(x * 1000) / 10 : null);
  const mana = (x) => (x === 0 ? 0 : hp(x));
  const percent = (x, n) => (n ? Math.round((1000 * x) / n) / 10 : null);

  function bar(b) {
    return {
      x: nonnegative(b.x),
      y: nonnegative(b.y),
      width: positive(b.width),
      side: team(b.side),
      star: positive(b.star),
      slots: nonnegative(b.slots),
      hp_pct: hp(b.fill),
      mana_pct: mana(b.mana_fill),
    };
  }

  function sample(f, source, firstTime, points, tiles) {
    const bars = (source?.bars || []).map(bar);
    const mapped = new Map(f.units.filter((u) => u.id != null).map((u) => [u.id, u]));
    const used = new Set();
    const units = points.map((_, id) => {
      const u = mapped.get(id);
      const transition = f.transitions?.find((p) => p.id === id);
      const tile = tiles[u?.cell];
      const b = bars[u?.barIndex];
      if (b) used.add(u.barIndex);
      const state =
        u?.recovery === 'identity' || u?.recovery === 'occlusion'
          ? u.recovery
          : b
            ? 'observed'
            : u && f.ms === 0
              ? 'manual'
              : 'missing';
      const lane = state === 'occlusion' && u.hpSource === 'lane' && hp(u.fill) != null;
      return {
        instance: id + 1,
        state,
        cell: tile?.cell ?? null,
        half: tile?.side ?? null,
        at: tile?.at ?? null,
        uncertain: !tile || !!u.uncertain || state !== 'observed',
        bar_index: b ? u.barIndex : null,
        hp_pct: lane ? hp(u.fill) : (b?.hp_pct ?? null),
        hp_source: lane ? 'lane' : b?.hp_pct != null ? 'bar' : null,
        mana_pct: lane ? mana(u.manaFill) : (b?.mana_pct ?? null),
        ...(u?.between ? { between_ms: u.between.map(nonnegative) } : {}),
        ...(transition
          ? {
              from_cell: transition.from,
              to_cell: transition.to,
              between_ms: transition.between.map(nonnegative),
            }
          : {}),
      };
    });
    return {
      at_ms: f.ms,
      source_ms: firstTime + f.ms,
      kind: f.supplemental ? 'supplemental' : 'regular',
      ...(f.supplemental ? { target_ms: f.targetMs } : {}),
      bars,
      units,
      unassigned: bars.flatMap((_, i) => (used.has(i) ? [] : [i])),
      anonymous: f.units
        .filter((p) => p.id == null && bars[p.barIndex])
        .map((p) => ({ bar_index: p.barIndex, cell: p.cell })),
    };
  }

  const counts = () => ({
    window: 0,
    observed: 0,
    clear_cells: 0,
    hp_read: 0,
    hp_missing: 0,
    mana_read: 0,
    mana_missing: 0,
    lane_reads: 0,
    inferred: 0,
    missing: 0,
    movement_gaps: 0,
    unknown_tail: 0,
  });
  function withRates(c) {
    return {
      ...c,
      hp_read_pct: percent(c.hp_read, c.window),
      mana_read_pct: percent(c.mana_read, c.window),
      clear_cell_pct: percent(c.clear_cells, c.window),
    };
  }

  function collect({ motion, points, projected, checked, example, label, r }, tiles) {
    const { first, samples, extras = [], step, duration } = motion;
    const sources = new Map([...samples, ...extras].map((s) => [s.ms, s]));
    sources.set(0, first);
    const frames = projected.map((f) => sample(f, sources.get(f.ms), first.time, points, tiles));
    const base = frames.filter((f) => f.kind === 'regular');
    const totals = counts();
    const roster = points.map((p, i) => {
      const c = counts();
      // Last direct visual evidence, never model death or an imputed frame.
      const last = base.findLast((f) => f.units[i].state === 'observed')?.at_ms ?? null;
      for (const f of frames) {
        const u = f.units[i];
        if (u.state === 'missing') {
          if (last == null) u.state = 'untracked';
          else if (f.at_ms > last) u.state = 'after_last';
        }
        if (f.kind !== 'regular' || last == null) continue;
        if (f.at_ms > last) {
          c.unknown_tail++;
          continue;
        }
        c.window++;
        if (u.state === 'observed') c.observed++;
        if (!u.uncertain) c.clear_cells++;
        if (u.state === 'identity' || u.state === 'occlusion') c.inferred++;
        if (u.state === 'missing' || u.state === 'manual') c.missing++;
        if (u.from_cell != null) c.movement_gaps++;
        if (u.hp_source === 'lane') c.lane_reads++;
        if (u.hp_pct == null) c.hp_missing++;
        else c.hp_read++;
        if (u.mana_pct == null) c.mana_missing++;
        else c.mana_read++;
      }
      for (const key of Object.keys(c)) totals[key] += c[key];
      return {
        instance: i + 1,
        side: team(p.side),
        opening_at: /^[A-D][1-7]$/.test(p.at) ? p.at : null,
        star: positive(p.star),
        hero: positive(p.hero),
        items: (p.items || []).slice(0, 3).map(positive),
        detected_slots: nonnegative(p.slots),
        last_seen_ms: last,
        coverage: withRates(c),
      };
    });
    return {
      schema: 'jcc-round-trace/1',
      source: example ? 'example' : 'recording',
      stage: stage(label) || stage(first.stage),
      start_ms: first.time,
      duration_ms: duration ?? samples.at(-1)?.ms ?? 0,
      step_ms: step,
      width: first.width,
      height: first.height,
      opening_reviewed: !!checked,
      coverage: {
        ...withRates(totals),
        regular_frames: base.length,
        supplemental_frames: frames.length - base.length,
        blank_frames: base.filter((f) => !f.bars.length).length,
        unassigned_bars: base.reduce((n, f) => n + f.unassigned.length, 0),
        untracked: roster.filter((u) => u.last_seen_ms == null).length,
        opening_only: roster.filter((u) => u.last_seen_ms === 0).length,
        rereads: nonnegative(motion.review?.requested) ?? 0,
        failed_rereads: nonnegative(motion.review?.failed) ?? 0,
        skipped_rereads: nonnegative(motion.review?.skipped) ?? 0,
      },
      roster,
      frames,
      result: {
        outcome: team(r?.outcome),
        duration_ms: nonnegative(r?.duration_ms),
        damage: (r?.damage || []).map(nonnegative),
      },
    };
  }

  function holes(data) {
    return data.frames.flatMap((f) =>
      f.kind === 'regular'
        ? f.units.flatMap((u) => {
            const last = data.roster[u.instance - 1].last_seen_ms;
            return last != null && f.at_ms <= last && u.hp_pct == null
              ? [{ at_ms: f.at_ms, instance: u.instance }]
              : [];
          })
        : []
    );
  }

  function recording(rounds, tiles) {
    return {
      schema: 'jcc-recording/1',
      rounds: rounds.map((g) =>
        g.motion
          ? collect(g, tiles)
          : {
              stage: stage(g.r?.stage),
              start_ms: nonnegative(g.r?.start),
              unavailable: ['scouting', 'hidden_start'].find((k) => g.r?.flags?.includes(k)) || 'no_opening',
            }
      ),
    };
  }
  return { collect, holes, recording };
})();
