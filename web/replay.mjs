// Reader for an exported AlphaJCC report. No simulation, network or storage.
// Input is untrusted. Validate all indices and amounts consumed by playback
// before replacing the current report. A formation alone is never a replay.
export const ReplayFile = (() => {
  const sides = ['board', 'opponent'];
  const obj = (v) => v != null && typeof v === 'object' && !Array.isArray(v);
  const int = (v, max = 0x7fffffff, min = 0) => Number.isSafeInteger(v) && v >= min && v <= max;
  const txt = (v, n = 64) => typeof v === 'string' && v.length > 0 && v.length <= n;
  const token = (v) => txt(v) && /^[a-z][a-z0-9_]*$/.test(v);
  function matches(ref, row) {
    if (!row) return false;
    if (typeof ref === 'number') return ref === row.id;
    if (typeof ref !== 'string') return false;
    const value = ref.trim();
    return value === row.name || (/^\+?\d+$/.test(value) && Number(value) === row.id);
  }
  const check = (valid, message) => {
    if (!valid) throw Error(message);
  };
  function looksLike(data) {
    return (
      obj(data) &&
      (Object.hasOwn(data, 'replay') ||
        (obj(data.opening) && (Array.isArray(data.scores) || Object.hasOwn(data, 'outcome'))))
    );
  }
  function openingCell(side, at) {
    if (!/^[A-D][1-7]$/.test(at)) return -1;
    const local = 7 * (at.charCodeAt(0) - 65) + Number(at[1]) - 1;
    return side === 'board' ? 28 + local : 27 - local;
  }
  function validate(report, catalog) {
    const o = report?.opening,
      r = report?.replay,
      request = o?.request;
    check(obj(o) && obj(request), '文件缺少开局阵容。');
    check(o.schema === 'jcc-s19-sim/1', '无法读取该版本的战报格式。');
    check(obj(r) && Array.isArray(r.frames) && r.frames.length > 0, '这份战报没有逐帧记录。');
    check(o.columns === 7 && o.rows_per_side === 4, '本页仅支持双方各 4 排 7 列的棋盘。');
    check(
      txt(o.version) && txt(o.upstream, 128) && txt(request.profile) && txt(request.round, 16),
      '缺少版本或回合信息。'
    );
    check(int(report.seed, 0xffffffff) && report.seed === request.seed, '战报与开局种子不一致。');
    check(
      Array.isArray(o.assumptions) && o.assumptions.length <= 200 && o.assumptions.every((s) => txt(s, 4096)),
      '模型说明格式有误。'
    );
    const last = r.frames.length - 1;
    check(
      int(o.tick_ms, 60000, 1) &&
        int(o.max_ticks, 4096, 1) &&
        last <= o.max_ticks &&
        report.duration_ms === last * o.tick_ms,
      '回放时长、帧数和时间步不一致。'
    );
    const hero = new Map(catalog.heroes.map((h) => [h.id, h])),
      gear = new Map(catalog.items.map((i) => [i.id, i]));
    const members = [],
      occupied = new Set();
    for (const side of sides) {
      check(
        Array.isArray(o[side]) &&
          int(o[side].length, 28, 1) &&
          Array.isArray(request[side]) &&
          o[side].length === request[side].length,
        '开局双方的棋子数量不正确。'
      );
      for (const [i, m] of o[side].entries()) {
        const h = hero.get(m?.id),
          picked = request[side][i];
        check(
          h && m.key === h.key && m.actor === members.length && m.side === side && int(m.star, 4, 1),
          '开局棋子编号、形态、星级或阵营无效。'
        );
        check(
          txt(m.at, 2) && int(m.cell, 55) && openingCell(side, m.at) === m.cell && !occupied.has(m.cell),
          '开局坐标不符或重复占格。'
        );
        check(
          txt(picked?.at) &&
            picked.at.trim().toUpperCase() === m.at &&
            matches(picked.hero, h) &&
            (picked.star ?? request.star ?? m.star) === m.star,
          '请求与开局中的棋子、星级或站位不一致。'
        );
        check(
          Array.isArray(m.items) && m.items.length <= 3 && m.items.every((id) => gear.has(id)),
          '开局含无法识别的装备。'
        );
        const initial = picked.items ?? [];
        check(
          Array.isArray(initial) &&
            initial.length === m.items.length &&
            initial.every((item, n) => matches(item, gear.get(m.items[n]))),
          '请求与开局中的装备不一致。'
        );
        occupied.add(m.cell);
        members.push(m);
      }
    }
    const scores = report.scores,
      summons = report.summons;
    check(
      Array.isArray(scores) &&
        Array.isArray(summons) &&
        scores.length === members.length + summons.length &&
        scores.length <= 128,
      '计分表和召唤物数量不一致。'
    );
    const actor = (id) => int(id, scores.length - 1),
      cell = (id) => int(id, 55);
    const tick = (t) => int(t, last);
    const total = scores.map((score, i) => {
      const s = summons[i - members.length];
      if (i >= members.length) {
        check(
          s?.index === i &&
            int(s.side, 1) &&
            token(s.kind) &&
            (s.born === null || tick(s.born)) &&
            (s.cell === null || cell(s.cell)),
          '召唤物的实例编号、时间或位置无效。'
        );
      }
      check(
        score?.actor === i && score.side === (members[i]?.side ?? sides[s?.side]) && txt(score.name, 128),
        '计分表的单位顺序或阵营不一致。'
      );
      return {
        hp_damage: 0,
        shield_damage: 0,
        taken_hp: 0,
        absorbed: 0,
        overkill: 0,
        casts: 0,
        first_cast_ms: null,
      };
    });
    for (const [t, f] of r.frames.entries()) {
      const loc = '第 ' + t + ' 帧';
      check(
        f?.tick === t && Array.isArray(f.actors) && f.actors.length === scores.length,
        loc + '的时间或实例数量不正确。'
      );
      const taken = new Set();
      for (const [i, a] of f.actors.entries()) {
        check(cell(a?.cell) && (a.target === null || actor(a.target)), loc + '的格位或索敌编号无效。');
        check(
          token(a.action) &&
            int(a.max_hp) &&
            int(a.hp, a.max_hp) &&
            int(a.mana) &&
            int(a.mana_cap) &&
            int(a.shield) &&
            int(a.hp_damage) &&
            int(a.absorbed),
          loc + '的状态、血量、法力或护盾无效。'
        );
        if (t === 0 && members[i]) check(a.cell === members[i].cell, '首帧与开局格位不一致。');
        if (a.hp > 0) {
          check(!taken.has(a.cell), loc + '有多枚存活棋子处于同一格。');
          taken.add(a.cell);
          if (!members[i]) {
            const born = summons[i - members.length].born;
            check(born != null && born <= t, loc + '有尚未登场的召唤物。');
          }
        }
        if (t === last) check(scores[i].hp === a.hp, '末帧与终局余血不一致。');
      }
    }
    const alive = sides.map((side) => scores.some((s) => s.side === side && s.hp > 0));
    const outcome = alive[0] ? (alive[1] ? 'timeout' : 'board') : alive[1] ? 'opponent' : 'double_ko';
    check(report.outcome === outcome, '末帧存活阵营与胜负不一致。');
    for (const kind of ['equipment', 'movements', 'stuns', 'attacks', 'casts', 'hits']) {
      const events = kind === 'equipment' && r[kind] === undefined ? [] : r[kind];
      check(Array.isArray(events) && events.length <= 100000, '事件列表缺失或过长。');
      let previous = -1;
      for (const e of events) {
        check(tick(e?.tick) && e.tick >= previous, '事件时间越界或顺序错误。');
        previous = e.tick;
        if (kind === 'equipment') {
          check(
            actor(e.actor) && gear.has(e.item) && (e.replaces == null || gear.has(e.replaces)),
            '装备变更中的实例或装备无效。'
          );
          continue;
        }
        if (kind === 'movements') {
          check(
            actor(e.actor) &&
              cell(e.from) &&
              cell(e.to) &&
              (e.related == null || actor(e.related)) &&
              token(e.kind),
            '位移格位或关联实例无效。'
          );
          continue;
        }
        check(
          actor(e.source) && (actor(e.target) || (kind === 'casts' && e.target === null)),
          '事件来源或目标编号无效。'
        );
        if (kind === 'stuns') check(int(e.until_tick) && e.until_tick >= e.tick, '控制时间无效。');
        if (kind === 'casts') {
          const row = total[e.source];
          row.first_cast_ms ??= e.tick * o.tick_ms;
          row.casts++;
        }
        if (kind === 'hits') {
          check(
            int(e.launched, e.tick) &&
              int(e.hp_lost) &&
              int(e.absorbed) &&
              int(e.overkill) &&
              int(e.before_defense) &&
              int(e.after_defense) &&
              Number.isFinite(e.effective_resistance) &&
              token(e.trigger) &&
              token(e.school),
            '命中明细的时间或伤害异常。'
          );
          const source = total[e.source],
            target = total[e.target];
          source.hp_damage += e.hp_lost;
          source.shield_damage += e.absorbed;
          source.overkill += e.overkill;
          target.taken_hp += e.hp_lost;
          target.absorbed += e.absorbed;
        }
      }
    }
    const ledger = total.map(() => ({ dealt: 0, absorbed: 0 }));
    let nextHit = 0;
    for (const f of r.frames) {
      while (r.hits[nextHit]?.tick === f.tick) {
        const hit = r.hits[nextHit++];
        ledger[hit.source].dealt += hit.hp_lost;
        ledger[hit.target].absorbed += hit.absorbed;
      }
      for (const [i, a] of f.actors.entries()) {
        check(
          a.hp_damage === ledger[i].dealt && a.absorbed === ledger[i].absorbed,
          '第 ' + f.tick + ' 帧的逐笔伤害与累计扣血、吸收不一致。'
        );
      }
    }
    for (const [i, row] of total.entries()) {
      const score = scores[i];
      check(
        score.damage === row.hp_damage + row.shield_damage &&
          Object.entries(row).every(([k, v]) => score[k] === v),
        '第 ' + (i + 1) + ' 个实例的终局统计与逐笔记录不一致。'
      );
    }
    return report;
  }

  // Chronological snapshot comparison. Do not compare property order or
  // assume that a matching winner implies an identical fight.
  function difference(a, b) {
    if (a.opening.tick_ms !== b.opening.tick_ms) return { reason: 'clock' };
    const rows = (r) =>
      [...r.opening.board, ...r.opening.opponent]
        .map((m) => [m.side, m.id, m.at, m.star])
        .concat(r.summons.map((s) => [s.side, s.kind]));
    if (JSON.stringify(rows(a)) !== JSON.stringify(rows(b))) return { reason: 'roster' };
    const fields = [
      'cell',
      'hp',
      'max_hp',
      'shield',
      'mana',
      'mana_cap',
      'target',
      'action',
      'hp_damage',
      'absorbed',
    ];
    for (let t = 0; t < Math.max(a.replay.frames.length, b.replay.frames.length); t++) {
      const prev = a.replay.frames[t],
        next = b.replay.frames[t];
      if (!prev || !next) return { reason: 'end', tick: t };
      for (const [actor, x] of prev.actors.entries()) {
        const field = fields.find((k) => x[k] !== next.actors[actor][k]);
        if (field) return { reason: 'frame', tick: t, actor, field };
      }
    }
    return null;
  }
  return { looksLike, validate, difference };
})();
