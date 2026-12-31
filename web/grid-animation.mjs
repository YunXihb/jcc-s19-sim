// Common display clock and renderer for the interactive board and the GIF.
export const GridAnimation = (() => {
  const width = 760,
    height = 784;
  const side = (s) => s === 'opponent' || s === 'board';
  const cell = (n) => Number.isInteger(n) && n >= 0 && n < 56;
  const hp = (n) => n === null || (Number.isFinite(n) && n >= 0 && n <= 100);
  const validTime = (n) => Number.isSafeInteger(n) && n >= 0;
  const validState = new Set([
    'observed',
    'manual',
    'missing',
    'untracked',
    'after_last',
    'identity',
    'occlusion',
  ]);
  function validate(data) {
    const fail = () => {
      throw Error('轨迹的时间、棋子或格子无效。请导入从工作台导出的实战数据 JSON。');
    };
    if (
      data?.schema !== 'jcc-round-trace/1' ||
      !validTime(data.start_ms) ||
      !validTime(data.duration_ms) ||
      data.duration_ms < 40 ||
      data.duration_ms > 180000 ||
      !Array.isArray(data.roster) ||
      !data.roster.length ||
      data.roster.length > 56 ||
      !Array.isArray(data.frames) ||
      data.frames.length < 2 ||
      data.frames.length > 4000 ||
      data.frames[0]?.at_ms !== 0
    )
      fail();
    const ids = new Set();
    for (const p of data.roster) {
      if (!side(p?.side) || !Number.isSafeInteger(p.instance) || p.instance < 1 || ids.has(p.instance))
        fail();
      ids.add(p.instance);
    }
    let last = -1,
      visible = false;
    for (const f of data.frames) {
      if (
        !validTime(f?.at_ms) ||
        f.at_ms <= last ||
        f.at_ms > data.duration_ms ||
        !Array.isArray(f.units) ||
        f.units.length !== ids.size ||
        !Array.isArray(f.anonymous) ||
        !Array.isArray(f.bars) ||
        f.anonymous.length > 56
      )
        fail();
      const seen = new Set();
      for (const u of f.units) {
        if (
          !ids.has(u?.instance) ||
          seen.has(u.instance) ||
          !validState.has(u.state) ||
          (u.cell !== null && !cell(u.cell)) ||
          !hp(u.hp_pct) ||
          !hp(u.mana_pct ?? null)
        )
          fail();
        seen.add(u.instance);
        if (u.cell !== null) visible = true;
      }
      for (const a of f.anonymous) {
        const b = f.bars[a?.bar_index];
        if (
          !cell(a?.cell) ||
          !validTime(a.bar_index) ||
          !side(b?.side) ||
          !hp(b.hp_pct) ||
          !hp(b.mana_pct ?? null)
        )
          fail();
        visible = true;
      }
      last = f.at_ms;
    }
    if (!visible) fail();
    return data;
  }
  function traces(input) {
    const list = input?.schema === 'jcc-recording/1' ? input.rounds : [input];
    if (!Array.isArray(list) || !list.some((d) => d?.schema === 'jcc-round-trace/1'))
      throw Error('文件中没有可播放的实战轨迹。请选择对局录像或实战数据 JSON。');
    return list.filter((d) => !d?.unavailable).map(validate);
  }
  function position(cell) {
    const row = Math.floor(cell / 7);
    return { x: 380 + 92 * ((cell % 7) - 3.25 + (row % 2) / 2), y: 112 + 80 * row };
  }
  function prepare(data, names = new Map()) {
    validate(data);
    const roster = new Map(data.roster.map((p) => [p.instance, p]));
    const duration = data.duration_ms;
    const stage = /^[1-9]-[0-9]$/.test(data.stage) ? data.stage : null;
    const frames = data.frames.map((f) => {
      const pieces = [],
        gaps = [];
      for (const u of f.units) {
        const p = roster.get(u.instance);
        const name = names.get(p.hero);
        if (u.cell === null) {
          const range = u.between_ms;
          if (
            u.state === 'missing' &&
            cell(u.from_cell) &&
            cell(u.to_cell) &&
            u.from_cell !== u.to_cell &&
            Array.isArray(range) &&
            range.length === 2 &&
            range.every(validTime) &&
            range[0] < f.at_ms &&
            range[1] > f.at_ms &&
            range[1] - range[0] <= 1501
          ) {
            gaps.push({
              instance: u.instance,
              side: p.side,
              state: 'occlusion',
              cell: null,
              hp: null,
              mana: null,
              named: !!name,
              label: name || u.instance + ' 号',
              from: u.from_cell,
              to: u.to_cell,
            });
          }
          continue;
        }
        pieces.push({
          ...position(u.cell),
          cell: u.cell,
          instance: u.instance,
          side: p.side,
          label: name || u.instance + ' 号',
          named: !!name,
          hp: u.hp_pct,
          mana: u.mana_pct ?? null,
          uncertain: !!u.uncertain || u.state !== 'observed',
          state: u.state,
        });
      }
      for (const a of f.anonymous) {
        const b = f.bars[a.bar_index];
        pieces.push({
          ...position(a.cell),
          cell: a.cell,
          instance: null,
          side: b.side,
          label: '待辨认',
          named: false,
          hp: b.hp_pct,
          mana: b.mana_pct ?? null,
          uncertain: true,
          state: 'anonymous',
        });
      }
      return { ms: f.at_ms, pieces, gaps };
    });
    // An in-between reading can be on the common edge of two hexes.
    // Ease across that reading only if both endpoints are unambiguous and
    // every intermediate frame still sees this same instance on either hex.
    const spans = new WeakMap(),
      last = new Map();
    for (const [i, f] of frames.entries()) {
      for (const end of f.pieces) {
        if (end.uncertain || end.instance == null) continue;
        const prior = last.get(end.instance);
        last.set(end.instance, { index: i, p: end });
        if (!prior || prior.p.cell === end.cell || Math.hypot(end.x - prior.p.x, end.y - prior.p.y) > 94)
          continue;
        const start = frames[prior.index].ms;
        if (f.ms - start > 550) continue;
        const run = frames
          .slice(prior.index, i)
          .map((frame) => frame.pieces.find((u) => u.instance === end.instance));
        if (run.some((p) => !p || p.state !== 'observed' || (p.cell !== prior.p.cell && p.cell !== end.cell)))
          continue;
        const span = { p: prior.p, q: end, start, duration: f.ms - start };
        for (const p of run) spans.set(p, span);
      }
    }
    function at(time, smooth = true) {
      const ms = Math.max(0, Math.min(duration, Math.round(time) || 0));
      let i = 0,
        end = frames.length;
      while (i + 1 < end) {
        const mid = (i + end) >> 1;
        if (frames[mid].ms <= ms) i = mid;
        else end = mid;
      }
      const f = frames[i];
      const snapshot = { ms, index: i, observed: f.ms, pieces: f.pieces, gaps: f.gaps };
      if (!smooth) return snapshot;
      const pieces = f.pieces.map((piece) => {
        const span = spans.get(piece);
        if (!span) return piece;
        const { p, q, start, duration } = span;
        const t = (ms - start) / duration,
          ease = t * t * (3 - 2 * t);
        return { ...piece, x: p.x + (q.x - p.x) * ease, y: p.y + (q.y - p.y) * ease };
      });
      return { ...snapshot, pieces };
    }
    return { frames, duration, stage, partial: !!data.partial, at };
  }
  function stamp(ms, places = 1) {
    const t = Math.round(ms / 10 ** (3 - places));
    return (
      Math.floor(t / (60 * 10 ** places)) +
      ':' +
      ((t / 10 ** places) % 60).toFixed(places).padStart(3 + places, '0')
    );
  }
  return { width, height, traces, position, prepare, stamp };
})();

// Coordinates and colors are deliberately identical in the player and file.
export const GridPainter = (() => {
  const c = {
    paper: '#ffffff',
    ink: '#183833',
    muted: '#566e68',
    light: '#dce8e4',
    board: '#087565',
    opponent: '#bf5136',
    boardHex: '#edf6f2',
    boardEdge: '#c9e1d8',
    boardText: '#7b9d92',
    opponentHex: '#fcf1eb',
    opponentEdge: '#edd7ca',
    opponentText: '#ba8c79',
    boardLow: '#054a44',
    opponentLow: '#80331f',
    boardPale: '#adf0da',
    opponentPale: '#ffdac2',
    health: '#83ee85',
    mana: '#49bdff',
    track: '#132729',
    unread: '#9badaf',
    hpLabel: '#23804e',
    mpLabel: '#1b77ba',
  };
  const swatches = Object.values(c);
  const cells = Array.from({ length: 56 }, (_, i) => {
    const r = Math.floor(i / 7),
      side = r > 3 ? 'board' : 'opponent';
    const label = 'DCBAABCD'[r] + (r > 3 ? (i % 7) + 1 : 7 - (i % 7));
    return { ...GridAnimation.position(i), label, side };
  });
  function label(ctx, s, x, y, size, color = c.ink, weight = 600, align = 'center', max = 700) {
    ctx.font = weight + ' ' + size + 'px "PingFang SC", system-ui, sans-serif';
    ctx.fillStyle = color;
    ctx.textAlign = align;
    ctx.textBaseline = 'middle';
    ctx.fillText(s, x, y, max);
  }
  function hex(ctx, x, y, r, fill, outline, line = 1.5, dashed = false) {
    ctx.beginPath();
    for (let i = 0; i < 6; i++) {
      const a = (i * Math.PI) / 3;
      ctx.lineTo(x + Math.sin(a) * r, y - Math.cos(a) * r);
    }
    ctx.closePath();
    ctx.fillStyle = fill;
    ctx.fill();
    if (!outline) return;
    ctx.lineWidth = line;
    ctx.strokeStyle = outline;
    if (dashed) ctx.setLineDash([6, 5]);
    ctx.stroke();
    if (dashed) ctx.setLineDash([]);
  }
  function dot(ctx, x, y, r, color) {
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fillStyle = color;
    ctx.fill();
  }
  function marker(ctx, p, photo) {
    const { x, y, side, hp } = p;
    const color = c[side];
    hex(ctx, x, y, 51, c.paper, color, 2.6, p.uncertain);
    hex(ctx, x, y, 47, color);
    if (photo) {
      ctx.save();
      hex(ctx, x, y, 43, c[side + 'Low']);
      ctx.clip();
      ctx.drawImage(photo, x - 38, y - 36, 76, 76);
      ctx.fillStyle = c[side + 'Low'];
      ctx.fillRect(x - 39, y + 15, 78, 31);
      ctx.restore();
    }
    const bar = (value, tone, top) => {
      ctx.fillStyle = c.track;
      ctx.fillRect(x - 30, top - 1, 60, 8);
      if (value === null) {
        ctx.fillStyle = c.unread;
        for (let j = 0; j < 7; j++) ctx.fillRect(x - 27 + 8 * j, top + 2, 5, 2);
      } else {
        ctx.fillStyle = tone;
        if (value > 0) ctx.fillRect(x - 28, top, Math.max(1, Math.round(0.56 * value)), 5);
      }
    };
    const top = photo ? -31 : -21;
    bar(hp, c.health, y + top);
    bar(p.mana, c.mana, y + top + 7);
    if (photo) {
      dot(ctx, x - 30, y + 1, 10, c[side + 'Low']);
      label(ctx, p.instance, x - 30, y + 1, 12, c.paper, 700);
    } else if (p.named) {
      label(ctx, '#' + p.instance, x, y - 31, 12, c.paper, 650);
    }
    const value = hp != null ? hp.toFixed(1) + '%' : p.state === 'occlusion' ? '遮挡' : '—';
    if (photo) {
      label(ctx, p.named && hp != null ? p.label : value, x, y + 23, 14, c.paper, 650, 'center', 54);
    } else {
      label(ctx, p.label, x, y + 6, p.named && p.label.length > 3 ? 17 : 20, c.paper, 700, 'center', 73);
      label(ctx, value, x, y + 24, 14, c.paper, 600);
    }
  }
  function board(ctx) {
    ctx.fillStyle = c.paper;
    ctx.fillRect(0, 0, 760, 784);
    ctx.lineJoin = 'round';
    for (const p of cells) {
      hex(ctx, p.x, p.y, 51, c[p.side + 'Hex'], c[p.side + 'Edge']);
      label(ctx, p.label, p.x, p.y + 1, 15, c[p.side + 'Text'], 500);
    }
  }
  // Two timed endpoints are evidence for a gap, not an observed middle hex.
  function crossing(ctx, p) {
    const from = cells[p.from],
      to = cells[p.to];
    const x = (from.x + to.x) / 2,
      y = (from.y + to.y) / 2;
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(from.x, from.y);
    ctx.lineTo(to.x, to.y);
    ctx.strokeStyle = c[p.side];
    ctx.lineWidth = 3;
    ctx.setLineDash([6, 5]);
    ctx.stroke();
    ctx.fillStyle = c.paper;
    ctx.fillRect(x - 33, y - 12, 66, 24);
    label(ctx, '#' + p.instance + ' 遮挡', x, y, 14, c[p.side], 650);
    ctx.restore();
  }
  const backgrounds = new WeakMap();
  function draw(ctx, animation, snapshot, portraits) {
    const { ms, pieces } = snapshot;
    if (!backgrounds.has(ctx)) {
      board(ctx);
      backgrounds.set(ctx, ctx.getImageData(0, 0, 760, 784));
    }
    ctx.putImageData(backgrounds.get(ctx), 0, 0);
    label(
      ctx,
      animation.stage ? '回合  ' + animation.stage : animation.partial ? '可见片段' : '对局录像',
      36,
      29,
      22,
      c.ink,
      700,
      'left'
    );
    const clock = GridAnimation.stamp(ms, 2) + '  /  ' + GridAnimation.stamp(animation.duration, 2);
    label(ctx, clock, 724, 29, 20, c.ink, 600, 'right');
    ctx.fillStyle = c.light;
    ctx.fillRect(187, 27, 306, 5);
    ctx.fillStyle = c.board;
    ctx.fillRect(187, 27, Math.round((306 * ms) / animation.duration), 5);
    for (const gap of snapshot.gaps) crossing(ctx, gap);
    for (const p of pieces) marker(ctx, p, portraits?.get(p.instance));
    for (const [i, side] of ['opponent', 'board'].entries()) {
      const count = pieces.filter((p) => p.side === side).length;
      const x = 44 + i * 128;
      dot(ctx, x, 754, 7, c[side]);
      label(ctx, (i ? '我方  ' : '对方  ') + count, x + 16, 754, 19, c[side], 700, 'left');
    }
    if (pieces.length) {
      for (const [i, key] of ['hpLabel', 'mpLabel'].entries()) {
        ctx.fillStyle = c[key];
        ctx.fillRect(347 + i * 83, 750, 21, 7);
        label(ctx, i ? '法力' : '生命', 374 + i * 83, 754, 16, c[key], 600, 'left');
      }
      label(ctx, '条内虚线表示读数缺失', 724, 754, 16, c.muted, 500, 'right');
    } else label(ctx, '当前画面未能定位棋子', 724, 754, 16, c.muted, 500, 'right');
  }
  return { draw, swatches };
})();
