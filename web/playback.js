// A replay is immutable. The clock only selects snapshots; it never advances combat state.
const player = {
  frame: 0,
  speed: 1,
  active: false,
  focus: 0,
  display: 'damage',
  side: 'all',
  filter: 'key',
  label: '',
  events: [],
  byTick: [],
  scores: [],
  actors: [],
  context: null,
};
const moveNames = {
  walk: '移动',
  opening_jump: '跃迁',
  sweep: '突刺',
  strafe: '横移',
  dive: '突进',
  cross: '穿越',
  land: '落地',
  return: '返回',
  pull: '拉动',
};
const summonNames = {
  copy: '分身',
  idol: '雕像',
  ghoul: '召唤物',
  maiden: '侍从',
  void: '虚空造物',
  dummy: '假人',
  statue: '雕像',
  rock: '岩石',
};
const metricNames = { damage: '输出', taken: '承伤', hp: '扣血', shield: '破盾' };
const filterNames = {
  key: '关键事件',
  equipment: '穿装',
  cast: '施法',
  hit: '逐笔伤害',
  move: '位移',
  attack: '普攻',
  stun: '控制',
  death: '阵亡',
};
const actionText = {
  idle: '待机',
  empowered: '强化攻击',
  pulse: '范围施法',
  bolt: '弹道施法',
  ward: '护盾',
  out: '离场',
  utility: '辅助施法',
  rescue: '救援',
  spawn: '登场',
  attack: '普攻',
  cast: '施法',
  move: '移动',
  walk: '移动',
  dead: '阵亡',
  stun: '眩晕',
  stunned: '眩晕',
  spell: '施法',
  windup: '前摇',
  locked: '行动中',
  wait: '等待',
  dash: '位移',
  channel: '引导',
};
const outcomeName = (o) => outcomes[o] || '未结算';
function indexReport(report) {
  const { opening, replay: r, summons, scores } = report;
  const members = allUnits(opening);
  const actors = scores.map(
    (s, i) =>
      members[i] || {
        actor: i,
        side: s.side,
        name: summonNames[s.name] || s.name,
        star: 0,
        at: '召唤物',
        items: [],
      }
  );
  const entries = [];
  const add = (event, kind, key = false) => entries.push({ ...event, kind, key });
  for (const c of r.equipment || []) add({ ...c, source: c.actor }, 'equipment', true);
  for (const c of r.casts) add(c, 'cast', true);
  for (const m of r.movements)
    add({ tick: m.tick, source: m.actor, target: m.related, motion: m }, 'move', m.kind !== 'walk');
  for (const a of r.attacks) add(a, 'attack');
  for (const stun of r.stuns) add(stun, 'stun', true);
  for (const hit of r.hits) add(hit, 'hit');
  const byTick = r.frames.map(() => []);
  const totals = actors.map(() => ({ damage: 0, taken: 0, hp: 0, shield: 0 }));
  for (const h of r.hits) byTick[h.tick].push(h);
  const stats = r.frames.map((f, t) => {
    for (const hit of byTick[t]) {
      const value = hit.hp_lost + hit.absorbed;
      totals[hit.source].damage += value;
      totals[hit.source].hp += hit.hp_lost;
      totals[hit.source].shield += hit.absorbed;
      totals[hit.target].taken += value;
    }
    for (const [index, a] of f.actors.entries()) {
      if (t > 0 && a.hp <= 0 && r.frames[t - 1].actors[index].hp > 0)
        add({ tick: t, source: index }, 'death', true);
    }
    return totals.map((row) => ({ ...row }));
  });
  for (const s of summons) if (s.born != null) add({ tick: s.born, source: s.index }, 'birth', true);
  entries.sort((a, b) => a.tick - b.tick);
  Object.assign(player, { actors, events: entries, byTick, scores: stats, visible: [], activeEvent: -1 });
}
function caps() {
  return state.report.replay.frames.length - 1;
}
function currentSnapshot() {
  return state.report.replay.frames[player.frame];
}
function timeAt(tick) {
  return tick * state.report.opening.tick_ms;
}
function actorText(index) {
  const m = player.actors[index];
  return m ? nameWithSide(m) : '—';
}
function showReport(
  report,
  label,
  { auto = false, context = null, cursor = null, link = null, request = null, archive = null } = {}
) {
  if (state.page === 'actual') {
    cancelScan();
    evidence.node?.pause?.();
  }
  pause();
  if (modal.open) modal.close();
  indexReport(report);
  state.report = report;
  state.page = 'replay';
  const cell = tiles[state.cell];
  const unit = cursor?.unit;
  const sameActor = unit && report.opening[unit.side].filter((m) => m.id === unit.id);
  const focus =
    (
      sameActor?.find((m) => m.at === unit.at) ??
      sameActor?.find((m) => m.actor === unit.actor) ??
      sameActor?.[0] ??
      report.opening[cell.side].find((m) => m.at === cell.at)
    )?.actor ?? 0;
  if (!cursor) Object.assign(player, { filter: 'key', display: 'damage', side: 'all' });
  // Keep the binding only for the exact, reviewed opening from this scan.
  const original = !archive && request && scan.deployed?.request === request ? scan.deployed : null;
  Object.assign(player, { focus, label, context, original, archive });
  resetTimeline(link, cursor?.frame || 0);
  renderPage();
  if (auto) play();
}
function loadReplay(request, label, auto = false, context = null, cursor = null, link = null) {
  return task(async () => {
    const report = await api('replay', request);
    showReport(report, label, { auto, context, cursor, link, request });
  });
}

let pendingReplay = null;
function offerReplayFile(report, label) {
  let failure = '';
  try {
    ReplayFile.validate(report, data.catalog);
  } catch (e) {
    failure = e.message;
  }
  const opening = report.opening;
  const canEdit = Array.isArray(opening?.request?.board) && Array.isArray(opening?.request?.opponent);
  const file = { report, label, valid: !failure };
  pendingReplay = file;
  const saved = failure
    ? ''
    : `<h3>${esc(label)}</h3>
    <p>${esc(opening.request.round)} · ${esc(profiles[opening.request.profile] || opening.request.profile)} · 种子 ${report.seed}</p>
    <p>${report.replay.frames.length} 帧 · ${secs(report.duration_ms)} · ${outcomeName(report.outcome)}</p>
    <p class="hint">记录版本 ${esc(opening.version)} · 步长 ${opening.tick_ms} ms · 当前版本 ${esc(data.version)}</p>
    <p class="hint">原始记录从文件直接播放。重算使用同一开局和种子，可能产生不同结果。两者都会保留当前编辑器的阵容。</p>`;
  dialog(
    failure ? '无法播放原始记录' : '打开战斗记录',
    failure
      ? `<p>${esc(failure)}</p><p class="hint">${canEdit ? '可单独校验并载入开局，之后可用当前版本重新推演。' : '当前内容已保留，请重新选择含逐帧数据的战报。'}</p>`
      : saved,
    (canEdit ? btn('editFileOpening', '只载入开局', 'board', 'btn plain') : '') +
      (failure
        ? btn('close', '关闭')
        : btn('recomputeFile', '按当前版本重算', 'replay') +
          btn('readReplayFile', '查看原始记录', 'film', 'btn primary'))
  );
  modal.addEventListener(
    'close',
    () => {
      if (pendingReplay === file) pendingReplay = null;
    },
    { once: true }
  );
}
actions.editFileOpening = () => {
  const file = pendingReplay || player.archive;
  if (file) return loadFormation(clone(file.report.opening.request), file.label);
};
function fileCursor(report) {
  if (!player.archive || !state.report) return null;
  return { unit: player.actors[player.focus], frame: Math.floor(player.elapsed / report.opening.tick_ms) };
}
actions.readReplayFile = () => {
  const file = pendingReplay || player.archive;
  if (!file?.valid) return;
  const cursor = pendingReplay ? null : fileCursor(file.report);
  showReport(file.report, file.label, { archive: { ...file, original: true }, cursor });
};
actions.recomputeFile = () => {
  const file = pendingReplay || player.archive;
  if (!file?.valid) return;
  const fromDialog = !!pendingReplay;
  return task(async () => {
    const request = clone(file.report.opening.request);
    request.seed = file.report.seed;
    const result = await api('replay', request);
    const archive = { ...file, original: false, difference: ReplayFile.difference(file.report, result) };
    showReport(result, file.label, { archive, cursor: fromDialog ? null : fileCursor(result) });
  });
};
function replayOrigin() {
  const a = player.archive;
  if (!a) return '';
  const o = a.report.opening;
  const info = `原始记录 v${esc(o.version)} · ${esc(o.request.profile)} · ${o.tick_ms} ms / 帧`;
  if (a.original) return `<div class="hint" data-origin="file">只读 · ${info}</div>`;
  const diff = a.difference;
  const first = !diff
    ? '逐帧状态相同'
    : diff.reason === 'clock'
      ? '时间步不同'
      : diff.reason === 'roster'
        ? '参战实例不同'
        : `首处帧差异 ${secs(diff.tick * o.tick_ms)}`;
  const result = (r) => outcomeName(r.outcome) + ' ' + secs(r.duration_ms);
  return `<div class="hint" data-origin="recomputed" title="${info}">当前版本重算 · ${result(a.report)} → ${result(state.report)} · ${first}</div>`;
}
function simulate(auto) {
  ensureReady();
  return loadReplay(state.request, state.name, auto);
}
actions.simulate = () => simulate(true);
actions.backToEdit = () => go('edit');
actions.exportReplay = () => download('战斗记录-' + state.report.seed, state.report);
actions.compareReplay = () => {
  pause();
  if (modal.open) modal.close();
  const report = state.report;
  if (state.metrics?.replay === report) return go('actual');
  const start = () =>
    task(async () => {
      // The editor may have a different board or seed (for example after A/B replay).
      const request = clone(report.opening.request);
      request.seed = report.seed;
      const batch = await api('sample', { request, runs: 1 });
      if (
        batch.mean_duration_ms !== report.duration_ms ||
        countOutcome(batch)[batch.outcome_order.indexOf(report.outcome)] !== 1
      )
        throw Error('本机重新推演与这份回放不一致，已保留原对照');
      const origin = player.original;
      const round = origin && scan.report?.rounds[origin.index];
      const linked =
        round &&
        origin.report === scan.report &&
        round.stage === request.round &&
        round.start === evidence.start &&
        !round.flags.includes('scouting');
      clearEvidence();
      if (linked) evidence.start = round.start;
      state.metrics = { request, batch, runs: 1, label: player.label, replay: report };
      await go('actual');
      if (linked && round.outcome) actions.reviewScore(String(origin.index));
      else $('#manual-case')?.scrollIntoView({ block: 'start' });
    });
  if (state.metrics)
    return ask(
      '用这场回放做对照',
      '这会替换当前固定的预测和未保存的实测输入。保存在记录库里的内容不变。',
      '切换对照',
      start
    );
  return start();
};
function replayComparisonButton() {
  return player.link || player.archive?.original
    ? ''
    : btn('compareReplay', '对比预测与实战', 'target', 'btn soft');
}
function renderReplay() {
  const { opening, seed } = state.report;
  const ctx = player.context;
  checkReference();
  main.innerHTML = `<div class="heading">
    <div class="row gap12">${player.link ? tool('backToActual', '返回实战对照', 'back') : tool('backToEdit', '返回布阵', 'back')}
      <div><h1>${esc(player.label)}</h1><small>${esc(describe(opening.request))} · 种子 ${seed}</small>${replayOrigin()}</div>
    </div>
    <div class="row gap8 wrap">
      ${player.archive ? (player.archive.original ? btn('recomputeFile', '按当前版本重算', 'replay', 'btn soft') : btn('readReplayFile', '查看原始记录', 'film', 'btn soft')) + btn('editFileOpening', '编辑开局', 'board') : ''}
      ${ctx?.layout ? btn('showLayoutResults', '返回候选', 'magic') : ''}
      ${ctx ? btn('switchCase', ctx.current === 'before' ? '查看调整后' : '查看调整前', 'swap', 'btn soft') : ''}
      ${replayComparisonButton()}${btn('summary', '终局战报', 'compare')}${btn('exportReplay', '导出回放', 'download')}${player.link ? btn('backToActual', '返回对照', 'target', 'btn primary') : btn('backToEdit', '返回编辑', 'board', 'btn primary')}
    </div></div>
    <div class="workspace replay ${player.link ? 'linked' : ''}">
      ${referencePanel()}
      <aside class="panel ranking">
        <div class="rank-head"><div class="row spread"><h3>伤害统计</h3>
          <select data-change="scoreSide" aria-label="查看一方伤害">${options({ all: '双方', ...team }, player.side)}</select></div>
          <div class="seg" id="score-tabs"></div>
        </div>
        <div class="scroll ranking-rows" id="ranking-rows"></div>
        <div class="rank-foot hint" id="rank-foot"></div>
      </aside>
      <section class="panel stage">
        <div class="row fight-head"><span class="opponent" id="enemy-left"></span>
          <b id="verdict"></b><span class="board" id="allies-left"></span></div>
        <div class="map-zone">${mapFrame(boardGrid(false), '')}</div>
        <div class="controls">
          <div class="row gap12"><b id="at-time"></b>
          <input type="range" aria-label="回放进度" id="progress" min="0" step="1" max="${player.timeline.last}" data-input="seek">
          <span>${secs(player.timeline.end)}</span></div>
          <div class="row spread transport"><div class="row">${tool('castStep', '上次施法', 'prev', -1)}${tool('frame', '上一帧', 'back', -1)}</div>
          <button class="play-btn" ${act('play')}></button>
          <div class="row">${tool('frame', '下一帧', 'next', 1)}${tool('castStep', '下次施法', 'step', 1)}</div>
          <select aria-label="播放速度" data-change="speed">${[0.25, 0.5, 1, 2, 4].map((v) => opt(v, v + '×', player.speed)).join('')}</select></div>
        </div>
      </section>
      <aside class="panel sidepane">
        <div id="actor-detail"></div>
        <div class="row spread log-head"><h3>战斗记录</h3>
          <select aria-label="事件筛选" data-change="eventKind">${options(filterNames, player.filter)}</select></div>
        <div class="scroll log-list" id="events"></div>
      </aside>
    </div>`;
  mountLinked();
  drawLog();
  drawMetrics();
  drawFrame();
}
function eventText(event) {
  const { source, target, kind, motion: m } = event;
  const from = actorText(source),
    to = actorText(target);
  if (kind === 'death') return from + ' 阵亡';
  if (kind === 'equipment') return from + ' ' + esc(equipmentText(event));
  if (kind === 'birth') return from + ' 登场';
  if (kind === 'move') return `${from} ${moveNames[m.kind] || '位移'} · ${m.from} → ${m.to}`;
  if (kind === 'cast') return `${from} 施法${target == null ? '' : ' → ' + to}`;
  if (kind === 'stun') return `${from} 控制 ${to}`;
  if (kind === 'attack') return `${from} 普攻 ${to}`;
  return `${from} → ${to} <b>${fmt(event.hp_lost + event.absorbed)}</b>${event.critical ? ' 暴击' : ''}`;
}
function drawLog() {
  player.visible = player.events
    .map((e, i) => ({ ...e, i }))
    .filter((e) => (player.filter === 'key' ? e.key : e.kind === player.filter));
  player.activeEvent = -1;
  $('#events').innerHTML =
    player.visible
      .map(
        (event) => `<button class="log-entry" ${act('jump', event.i)}
    title="${event.kind === 'hit' ? '跳到命中并查看明细' : '跳到本帧'}">
    <time>${(timeAt(event.tick) / 1000).toFixed(2)}</time><span>${eventText(event)}</span>
    ${event.kind === 'hit' ? icon('next', 14) : ''}</button>`
      )
      .join('') || empty('本局没有这类事件');
}
function trace(from, to, strong) {
  if (to == null || !tiles[to] || from === to) return '';
  const [x, y] = point(from),
    [a, b] = point(to);
  const dy = b - y,
    dx = a - x,
    ratio = 39 / Math.hypot(dx, dy);
  return `<path d="M${x} ${y}L${a - dx * ratio} ${b - dy * ratio}" stroke="${strong ? '#143e38' : '#b2884d'}" stroke-width="${strong ? 3.8 : 2.2}" stroke-dasharray="${strong ? '6 4' : '3 6'}" opacity="${strong ? 1 : 0.62}" />`;
}
function drawMap() {
  const actors = currentSnapshot().actors;
  const a = actors[player.focus],
    target = a.hp > 0 ? actors[a.target] : null;
  const recent = player.byTick[player.frame];
  const lines = recent
    .filter((h) => h.source === player.focus || h.target === player.focus)
    .map((h) => trace(actors[h.source]?.cell, actors[h.target]?.cell, false))
    .join('');
  $('.map-traces').innerHTML = lines + (target?.hp > 0 ? trace(a.cell, target.cell, true) : '');
  $('.markers').innerHTML = actors
    .map((v, i) => (v.hp > 0 ? marker(player.actors[i], v.cell, player.focus === i, v) : ''))
    .join('');
}
function drawMetrics() {
  $('#score-tabs').innerHTML = Object.entries(metricNames)
    .map(([k, label]) => btn('metric', label, '', 'seg-item ' + (player.display === k ? 'active' : ''), k))
    .join('');
  $('#rank-foot').textContent = {
    damage: '累计输出含破盾，不含过量伤害',
    taken: '累计承伤含护盾吸收',
    hp: '累计对生命造成的实际伤害',
    shield: '累计被目标护盾吸收的伤害',
  }[player.display];
}
function drawRanking() {
  const list = player.actors
    .filter((m) => player.side === 'all' || m.side === player.side)
    .map((m) => ({
      ...m,
      value: player.scores[player.frame][m.actor][player.display],
    }))
    .sort((a, b) => b.value - a.value);
  const peak = Math.max(1, list[0]?.value || 0);
  $('#ranking-rows').innerHTML = list
    .map(
      (
        m
      ) => `<button class="rank-row ${m.side} ${player.focus === m.actor ? 'chosen' : ''}" ${act('focusActor', m.actor)}>
    <span class="row spread"><span>${artTag('hero', m.id, '<i></i>')}${esc(m.name)} <small>${esc(m.at)}</small></span><b>${fmt(m.value)}</b></span>
    <span class="bar"><i style="width:${(m.value / peak) * 100}%"></i></span></button>`
    )
    .join('');
}

function drawDetail() {
  const i = player.focus,
    unit = player.actors[i],
    a = currentSnapshot().actors[i];
  const summon = state.report.summons.find((s) => s.index === i);
  const unborn = summon && (summon.born == null || summon.born > player.frame);
  const status = unborn ? '未登场' : a.hp === 0 ? '阵亡' : actionText[a.action] || a.action;
  const target = a.hp > 0 && a.target != null ? actorText(a.target) : '—';
  const active = (state.report.replay.equipment || []).filter((e) => e.actor === i && e.tick <= player.frame);
  const gear = gearAt(unit.items, active)
    .map((id) => artTag('item', id) + esc(items.get(id).name))
    .join(' · ');
  $('#actor-detail').innerHTML =
    `<div class="row spread"><h2>${artTag('hero', unit.id)}${esc(unit.name)} <small>${unit.star ? unit.star + '星 · ' + unit.at : '召唤物'}</small></h2>${tag(unit.side)}</div>
    <p class="hint">${gear || '无装备'}</p>
    <div class="row spread vitals"><span>生命</span><b>${fmt(a.hp)} / ${fmt(a.max_hp)}</b></div>
    <span class="bar ${unit.side}"><i style="width:${limit((a.hp / Math.max(1, a.max_hp)) * 100, 0, 100)}%"></i></span>
    <div class="row spread vitals"><span>法力 ${a.mana} / ${a.mana_cap}</span><span>护盾 ${a.shield}</span></div>
    <div class="focus-box"><div class="row spread"><span>当前动作</span><b>${esc(status)}</b></div>
      <div class="row spread"><span>锁定目标</span><b>${target}</b></div>
      <div class="row spread"><span>当前格号</span><b>${a.hp > 0 ? a.cell : '—'}</b></div></div>`;
}
function followLog() {
  const id = player.visible.findLastIndex((e) => e.tick <= player.frame);
  if (id === player.activeEvent) return;
  const box = $('#events');
  box.children[player.activeEvent]?.classList.remove('now');
  player.activeEvent = id;
  const el = box.children[id];
  if (!el) {
    box.scrollTop = 0;
    return;
  }
  el.classList.add('now');
  const top = el.offsetTop;
  if (top + el.offsetHeight > box.scrollTop + box.clientHeight || top < box.scrollTop)
    box.scrollTop = Math.max(0, top - box.clientHeight * 0.4);
}
function drawPlay() {
  const btn = $('.play-btn');
  if (!btn) return;
  const end = player.cursor >= player.timeline.last;
  btn.innerHTML = icon(player.active ? 'pause' : end ? 'replay' : 'play', 18);
  btn.setAttribute('aria-label', player.active ? '暂停' : end ? '重新播放' : '播放');
}
function drawFrame() {
  const end = player.frame >= caps();
  const alive = (side) =>
    player.actors.filter((m, i) => m.side === side && currentSnapshot().actors[i].hp > 0).length;
  $('#enemy-left').textContent = '对方 ' + alive('opponent') + ' 存活';
  $('#allies-left').textContent = '我方 ' + alive('board') + ' 存活';
  $('#verdict').textContent = end
    ? outcomeName(state.report.outcome)
    : player.frame
      ? '第 ' + player.frame + ' 帧'
      : '开局';
  $('#verdict').className = end ? state.report.outcome : '';
  $('#progress').value = player.cursor;
  $('#at-time').textContent = secs(player.elapsed);
  drawLinked();
  drawPlay();
  drawMap();
  drawRanking();
  drawDetail();
  followLog();
}
function pause() {
  player.active = false;
  cancelAnimationFrame(player.handle);
  $('#movie')?.pause();
  positionMovie();
  if (state.page === 'replay' && state.report) drawPlay();
}
function play() {
  if (player.active) return;
  if (player.cursor >= player.timeline.last) {
    setCursor(0);
    drawFrame();
  }
  player.active = true;
  player.anchor = performance.now();
  player.base = player.elapsed;
  startMovie();
  drawPlay();
  const loop = (now) => {
    if (!player.active || state.page !== 'replay' || !state.report) return;
    const tick = player.timeline.runningTick(elapsedPlayback(now));
    if (tick !== player.cursor) {
      setCursor(tick);
      drawFrame();
    }
    if (player.cursor >= player.timeline.last) pause();
    else player.handle = requestAnimationFrame(loop);
  };
  player.handle = requestAnimationFrame(loop);
}
function seek(frame) {
  pause();
  setCursor(frame);
  positionMovie();
  drawFrame();
}
function hitDetail(e) {
  const school = { physical: '物理', magic: '魔法', magical: '魔法', true: '真实' };
  const kind = { effect: '效果', attack: '普攻', cast: '施法' };
  const rows = [
    ['发起时间', secs(timeAt(e.launched))],
    ['结算时间', secs(timeAt(e.tick))],
    [
      '伤害类型',
      (school[e.school] || e.school) + ' · ' + (kind[e.trigger] || e.trigger) + (e.critical ? ' · 暴击' : ''),
    ],
    ['防御前', fmt(e.before_defense)],
    ['有效抗性', Number(e.effective_resistance).toFixed(1)],
    ['防御后', fmt(e.after_defense)],
    ['实际扣血', fmt(e.hp_lost)],
    ['护盾吸收', fmt(e.absorbed)],
    ['过量伤害', fmt(e.overkill)],
    ['计入输出', fmt(e.hp_lost + e.absorbed)],
  ];
  dialog(
    '命中明细',
    `<h3>${actorText(e.source)} → ${actorText(e.target)}</h3>
    <div class="breakdown">${rows.map(([label, v]) => `<div class="row spread"><span>${label}</span><b>${esc(v)}</b></div>`).join('')}</div>`,
    '',
    'narrow'
  );
}
actions.play = () => (player.active ? pause() : play());
actions.frame = (v) => seek(player.cursor + Number(v));
inputs.seek = (el) => seek(Number(el.value));
changes.speed = (el) => {
  const was = player.active;
  pause();
  player.speed = +el.value;
  if (was) play();
};
actions.castStep = (v) => {
  const forward = +v > 0;
  const casts = state.report.replay.casts;
  const target = forward
    ? casts.find((c) => c.tick > player.cursor)
    : casts.findLast((c) => c.tick < player.cursor);
  if (!target) {
    pause();
    return notify(forward ? '之后没有施法记录' : '之前没有施法记录');
  }
  player.focus = target.source;
  seek(target.tick);
};
actions.focusActor = (v) => {
  player.focus = +v;
  drawLinked();
  drawMap();
  drawDetail();
  drawRanking();
};
actions.metric = (v) => {
  player.display = v;
  drawMetrics();
  drawRanking();
};
changes.scoreSide = (el) => {
  player.side = el.value;
  drawRanking();
};
changes.eventKind = (el) => {
  player.filter = el.value;
  drawLog();
  followLog();
};
actions.jump = (v) => {
  const e = player.events[+v];
  player.focus = e.source;
  seek(e.tick);
  if (e.kind === 'hit') hitDetail(e);
};
document.addEventListener('visibilitychange', () => {
  if (document.hidden && state.page === 'replay') pause();
});

actions.summary = () => {
  pause();
  const { outcome, duration_ms, scores, opening } = state.report;
  const totals = sides.map((side) =>
    scores.filter((s) => s.side === side).reduce((acc, s) => acc + s.damage, 0)
  );
  const rows = (side) =>
    scores
      .filter((s) => s.side === side)
      .sort((a, b) => b.damage - a.damage)
      .map((s) => {
        const m = player.actors[s.actor];
        const first = state.report.replay.attacks.find((a) => a.source === s.actor);
        const tooltip = m.items.map((id) => items.get(id).name).join(' · ');
        return `<tr title="${esc(tooltip)}"><td><b class="${side}">${esc(m.name)}</b> <small>${esc(m.at)}</small></td>
      <td><b>${fmt(s.damage)}</b></td><td>${fmt(s.hp_damage)}</td><td>${fmt(s.shield_damage)}</td>
      <td>${fmt(s.taken_hp + s.absorbed)}</td><td>${fmt(s.hp)}</td><td>${first ? actorText(first.target) : '—'}</td>
      <td>${s.first_cast_ms == null ? '—' : btn('jumpFirstCast', secs(s.first_cast_ms), '', 'text-link', s.actor)}</td>
    </tr>`;
      })
      .join('');
  dialog(
    '终局战报 · ' + outcomeName(outcome) + ' · ' + secs(duration_ms),
    `<div class="row spread gap8"><b class="board">我方输出 ${fmt(totals[0])}</b>
      <b class="opponent">对方输出 ${fmt(totals[1])}</b></div>
      <div class="table-scroll"><table><thead><tr>${['棋子', '输出', '扣血', '破盾', '承伤', '余血', '首攻', '首施'].map((t) => `<th>${t}</th>`).join('')}</tr></thead>
      <tbody>${sides.map(rows).join('')}</tbody></table></div>
      <p class="hint">点击首施时间跳到该帧。输出和承伤包含护盾吸收，各自排除过量伤害。</p>
      <details class="notes"><summary>本局模型说明</summary>${opening.assumptions.map((v) => `<p class="hint">${esc(v)}</p>`).join('')}</details>`,
    btn('close', '关闭') + replayComparisonButton() + btn('endFrame', '定位到终局', 'step', 'btn primary'),
    'wide'
  );
};
actions.jumpFirstCast = (id) => {
  modal.close();
  player.focus = +id;
  seek(state.report.scores[+id].first_cast_ms / state.report.opening.tick_ms);
};
actions.endFrame = () => {
  modal.close();
  seek(caps());
};
