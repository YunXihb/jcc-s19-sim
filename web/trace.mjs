// Only the lineup, the marked clock and visible bars are inputs here.
// Never choose among look-alike actors using a forecast or a damage table.
export function traceRoster(units) {
  return units.filter((u) => units.filter((v) => v.star === u.star && v.side === u.side).length === 1);
}

export function traceSamples(units, frames, { stage, start, end }) {
  const distinct = traceRoster(units);
  const points = [];
  for (const frame of frames) {
    const { time, bars } = frame;
    if (time < start || time > end || (time - start) % 1000) continue;
    if (frame.stage && frame.stage !== stage) continue;
    if (!bars.some((b) => b.side === 'board') || !bars.some((b) => b.side === 'opponent')) continue;
    for (const unit of distinct) {
      const group = bars.filter((b) => b.side === unit.side && b.star === unit.star);
      if (group.length !== 1) continue;
      const bar = group[0];
      if (!Number.isFinite(bar.fill) || bar.fill <= 0 || bar.fill > 1) continue;
      const p = { actor: unit.actor, at_ms: time - start, percent: Math.round(bar.fill * 1000) / 10 };
      const { x, y, width } = bar;
      points.push({
        point: p,
        bar: { x, y, width },
        slots: bar.slots,
        time,
        width: frame.width,
        height: frame.height,
      });
    }
  }
  return points.sort((a, b) => a.point.actor - b.point.actor || a.point.at_ms - b.point.at_ms);
}

// Keep at most one numeric frame per combat second. Raw RGB data, labels,
// embeddings and unrelated keys from a file must never enter an exported report.
export function savedTraceFrames(frames, rounds, width, height) {
  if (frames == null) return undefined;
  const valid = (ok) => {
    if (!ok) throw Error('录像逐帧读数有误，请重新扫描');
  };
  valid(Array.isArray(frames) && frames.length <= 43201);
  const needed = new Set();
  for (const r of rounds) {
    if (r.flags.includes('hidden_start')) continue;
    const end = Math.min(r.end ?? r.end_range_ms?.[0] ?? Infinity, r.start + 45000);
    for (let t = r.start; t <= end; t += 1000) needed.add(t);
  }
  const out = [];
  let last = -1;
  for (const f of frames) {
    valid(f && Number.isSafeInteger(f.time) && f.time > last);
    last = f.time;
    if (!needed.has(f.time)) continue;
    valid(f.stage == null || (typeof f.stage === 'string' && /^[1-9]-[0-9]$/.test(f.stage)));
    valid(Array.isArray(f.bars) && f.bars.length <= 56);
    const bars = f.bars.map((b) => {
      valid(b && ['board', 'opponent'].includes(b.side) && [1, 2, 3].includes(b.star));
      valid([b.x, b.y, b.width, b.fill].every(Number.isFinite));
      valid(
        b.x >= 0 &&
          b.x < width &&
          b.y >= 0 &&
          b.y < height &&
          b.width > 0 &&
          b.width <= width &&
          b.fill >= 0 &&
          b.fill <= 1
      );
      valid(b.slots == null || [0, 1, 2, 3].includes(b.slots));
      return { side: b.side, star: b.star, fill: b.fill, x: b.x, y: b.y, width: b.width, slots: b.slots };
    });
    out.push({ time: f.time, stage: f.stage ?? null, width, height, bars });
  }
  return out.length ? out : undefined;
}

// Require two successive higher counts after an earlier observation. An
// obscured item may disappear temporarily, so never infer an unequip event.
export function slotIncreases(samples) {
  const changes = [];
  const prior = new Map();
  for (const [index, sample] of samples.entries()) {
    const {
      point: { actor, at_ms: at },
      slots,
    } = sample;
    if (!Number.isInteger(slots)) continue;
    const last = prior.get(actor);
    if (!last || slots === last.count) {
      prior.set(actor, { count: slots, at });
      continue;
    }
    if (slots < last.count) continue;
    const after = samples[index + 1];
    if (after?.point.actor !== actor || after.point.at_ms !== at + 1000 || after.slots !== slots) continue;
    changes.push({ actor, from: last.count, to: slots, start: last.at, end: at, index });
    prior.set(actor, { count: slots, at });
  }
  return changes;
}
