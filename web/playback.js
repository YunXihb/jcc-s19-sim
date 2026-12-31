// A replay is immutable. The clock only selects snapshots; it never advances combat state.
// Four-zone cockpit layout and per-actor tracking adapted from HayatoKanee/tft-s19-sim (PoroSight).
const player = {
  frame: 0,
  cursor: 0,
  elapsed: 0,
  videoMs: null,
  speed: 1,
  active: false,
  focus: 0,
  leftTab: 'squads',
  logScope: 'actor',
  castScope: 'actor',
  showAllTargets: false,
  display: 'damage',
  side: 'all',
  filter: 'all',
  label: '',
  events: [],
  byTick: [],
  scores: [],
  actors: [],
  index: null,
  visible: [],
  activeEvent: -1,
  context: null,
  link: null,
  timeline: null,
  original: null,
  archive: null,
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
  all: '全部事件',
  key: '关键事件',
  cast: '施法',
  attack: '普攻',
  damage: '伤害',
  aim: '索敌与移动',
  taken: '受击',
  equipment: '穿装',
  stun: '控制',
};
const eventKindLabels = {
  birth: '登场',
  equipment: '穿装',
  move: '移动',
  lock: '锁定',
  release: '失去目标',
  attack: '普攻',
  cast: '施法',
  stun: '控制',
  hit: '命中',
  effect: '效果',
  taken: '受击',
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
const timeStampSec = (ms) => (ms / 1000).toFixed(2).padStart(5, '0');

function buildFallbackIndex(report, count) {
  const r = report.replay;
  const byTick = r.frames.map(() => []);
  for (const h of r.hits || []) if (byTick[h.tick]) byTick[h.tick].push(h);
  const totals = Array.from({ length: count }, () => ({ damage: 0, taken: 0, hp: 0, shield: 0, casts: 0 }));
  const scoresByFrame = r.frames.map((_, t) => {
    for (const hit of byTick[t]) {
      const value = hit.hp_lost + hit.absorbed;
      if (totals[hit.source]) {
        totals[hit.source].damage += value;
        totals[hit.source].hp += hit.hp_lost;
        totals[hit.source].shield += hit.absorbed;
      }
      if (totals[hit.target]) totals[hit.target].taken += value;
    }
    return totals.map((row) => ({ ...row }));
  });
  return {
    lastFrame: Math.max(0, r.frames.length - 1),
    count,
    bornByActor: new Array(count).fill(0),
    summonByActor: new Map(),
    byActor: Array.from({ length: count }, () => []),
    globalEvents: [],
    byTick,
    launchesByTick: r.frames.map(() => new Set()),
    castsByTick: r.frames.map(() => new Set()),
    allCasts: (r.casts || []).map((c) => ({ tick: c.tick, source: c.source, target: c.target ?? null })),
    castsByActor: Array.from({ length: count }, (_, i) =>
      (r.casts || []).filter((c) => c.source === i).map((c) => c.tick)
    ),
    manaSeries: Array.from({ length: count }, () => []),
    scoresByFrame,
  };
}

function indexReport(report) {
  const { opening, summons, scores } = report;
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
  // Disambiguate duplicate champions on the same side by opening tile when rendering compact rows.
  const nameCounts = new Map();
  for (const m of actors) {
    const k = m.side + ':' + m.name;
    nameCounts.set(k, (nameCounts.get(k) || 0) + 1);
  }
  for (const m of actors) {
    m.shortName = nameCounts.get(m.side + ':' + m.name) > 1 && m.star ? `${m.name} (${m.at})` : m.name;
  }

  const index =
    typeof indexReplayTimeline === 'function'
      ? indexReplayTimeline(report, actors.length)
      : buildFallbackIndex(report, actors.length);

  Object.assign(player, {
    actors,
    index,
    events: index.globalEvents,
    byTick: index.byTick,
    scores: index.scoresByFrame,
    visible: [],
    activeEvent: -1,
  });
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
  return m ? nameWithSide({ ...m, name: m.shortName || m.name }) : '—';
}
function actorShortPlain(index) {
  const m = player.actors[index];
  return m ? m.shortName || m.name : '—';
}
function tileAtCell(cell) {
  const t = typeof tiles !== 'undefined' ? tiles[cell] : null;
  return t ? t.at : String(cell ?? '—');
}
function actorRole(unit) {
  if (!unit?.star || !unit.id || typeof heroes === 'undefined') return '召唤物';
  const h = heroes.get(unit.id);
  const prof = state.report?.opening?.request?.profile;
  const s = h && typeof data !== 'undefined' ? data.stats?.[prof]?.[h.key] : null;
  return s?.role || '棋子';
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
  const sameActor = unit && report.opening[unit.side]?.filter((m) => m.id === unit.id);
  // Layout comparisons move the same instances. Independent drafts may reorder them.
  const byActor = sameActor?.find((m) => m.actor === unit.actor);
  let focus = (
    (context?.layout ? byActor : null) ??
    sameActor?.find((m) => m.at === unit.at) ??
    byActor ??
    sameActor?.[0] ??
    report.opening[cell?.side]?.find((m) => m.at === cell?.at)
  )?.actor;
  if (focus == null) {
    const f0 = report.replay.frames[0]?.actors || [];
    const starters = player.actors.filter((m) => (player.index?.bornByActor[m.actor] ?? 0) === 0);
    starters.sort((a, b) => {
      const score = (m) =>
        100 * Number(m.side === 'board') +
        20 * Number((f0[m.actor]?.mana_cap || 0) > 0) +
        (m.items?.length || 0) * 4 +
        (m.star || 0);
      return score(b) - score(a);
    });
    focus = starters[0]?.actor ?? 0;
  }
  if (!cursor) {
    Object.assign(player, {
      filter: 'all',
      logScope: 'actor',
      castScope: 'actor',
      leftTab: 'squads',
      display: 'damage',
      side: 'all',
    });
  }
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

function replayMapFrame() {
  const extent = (key) => Math.ceil(Math.max(...tiles.map((t) => t[key])) + edge * 2);
  const w = extent('x'),
    h = extent('y');
  const midY = (point(21)[1] + point(28)[1]) / 2;
  return `<svg class="hexmap replay-hexmap" viewBox="0 0 ${w} ${h}" aria-label="战斗回放棋盘">
    <defs>
      <path id="hex" d="${hex}"/>
      <clipPath id="pawn-circle"><circle cx="0" cy="0" r="31"/></clipPath>
    </defs>
    <g class="cells">${boardGrid(false)}</g>
    <line class="replay-equator" x1="16" y1="${midY}" x2="${w - 16}" y2="${midY}"/>
    <g class="aux-traces"></g>
    <g class="markers"></g>
    <g class="map-traces"></g>
    <g class="impact-layer"></g>
  </svg>`;
}

function renderReplay() {
  const { opening, seed } = state.report;
  const ctx = player.context;
  checkReference();
  main.innerHTML = `<div class="heading replay-heading">
    <div class="row gap12">${player.link ? tool('backToActual', '返回实战对照', 'back') : tool('backToEdit', '返回布阵', 'back')}
      <div><h1>${esc(player.label)}</h1><small>${esc(describe(opening.request))} · 种子 ${seed}</small>${replayOrigin()}</div>
    </div>
    <div class="row gap8 wrap">
      ${player.archive ? (player.archive.original ? btn('recomputeFile', '按当前版本重算', 'replay', 'btn soft') : btn('readReplayFile', '查看原始记录', 'film', 'btn soft')) + btn('editFileOpening', '编辑开局', 'board') : ''}
      ${ctx?.layout ? btn('showLayoutResults', '返回候选', 'magic') : ''}
      ${ctx ? btn('switchCase', ctx.current === 'before' ? '查看调整后' : '查看调整前', 'swap', 'btn soft') : ''}
      ${replayComparisonButton()}${btn('summary', '终局战报', 'compare')}${btn('exportReplay', '导出回放', 'download')}${player.link ? btn('backToActual', '返回对照', 'target', 'btn primary') : btn('backToEdit', '返回编辑', 'board', 'btn primary')}
    </div></div>
    <div class="replay-deck ${player.link ? 'linked' : ''}">
      ${referencePanel()}
      <div class="replay-cockpit">
        <aside class="panel squads-rail">
          <div class="rail-switch">
            <div class="seg" id="left-tabs">
              ${btn('leftTab', '全员血蓝', '', 'seg-item ' + (player.leftTab === 'squads' ? 'active' : ''), 'squads')}
              ${btn('leftTab', '伤害排行', '', 'seg-item ' + (player.leftTab === 'ranking' ? 'active' : ''), 'ranking')}
            </div>
          </div>
          <div id="squads-view" class="squads-view" ${player.leftTab === 'squads' ? '' : 'hidden'}></div>
          <div id="ranking-view" class="ranking-view" ${player.leftTab === 'ranking' ? '' : 'hidden'}>
            <div class="rank-head">
              <div class="row spread"><small>统计维度</small>
                <select data-change="scoreSide" aria-label="查看一方伤害">${options({ all: '双方', ...team }, player.side)}</select>
              </div>
              <div class="seg" id="score-tabs"></div>
            </div>
            <div class="scroll ranking-rows" id="ranking-rows"></div>
            <div class="rank-foot hint" id="rank-foot"></div>
          </div>
        </aside>
        <section class="panel replay-arena">
          <div class="row fight-head">
            <span class="opponent" id="enemy-left"></span>
            <b id="verdict"></b>
            <span class="board" id="allies-left"></span>
          </div>
          <div class="map-zone replay-map-zone">${replayMapFrame()}</div>
        </section>
        <aside class="panel focus-rail">
          <div id="actor-detail"></div>
          <button type="button" class="lock-on" id="lock-on" data-act="focusTarget"></button>
          <div class="log-head">
            <div class="row spread gap8">
              <div class="seg compact-seg" id="log-scope-tabs">
                ${btn('logScope', '单棋', '', 'seg-item ' + (player.logScope === 'actor' ? 'active' : ''), 'actor')}
                ${btn('logScope', '全场', '', 'seg-item ' + (player.logScope === 'all' ? 'active' : ''), 'all')}
              </div>
              <select aria-label="事件筛选" data-change="eventKind">${options(filterNames, player.filter)}</select>
            </div>
          </div>
          <div class="scroll log-list" id="events"></div>
        </aside>
      </div>
      <section class="panel replay-transport">
        <div class="transport-bar">
          <div class="transport-tools">
            ${tool('frame', '上一帧（←）', 'back', -1)}
            <button class="play-btn" ${act('play')}></button>
            ${tool('frame', '下一帧（→）', 'next', 1)}
            <div class="timecode">
              <input id="replay-sec" type="text" inputmode="decimal" autocomplete="off" spellcheck="false" aria-label="输入秒数按回车跳转" title="输入秒数，回车跳到最近一帧">
              <span>/</span><span id="replay-dur">${secs(player.timeline.end)}</span>
            </div>
            <select aria-label="播放速度" data-change="speed">${[0.25, 0.5, 1, 2, 4].map((v) => opt(v, v + '×', player.speed)).join('')}</select>
          </div>
          <div class="lane-legend" id="lane-legend">
            <span class="leg-mana"><i></i>法力</span>
            <span class="leg-atk"><i></i>普攻</span>
            <span class="leg-hit"><i></i>命中</span>
            <span class="leg-cast">✦ 施法</span>
          </div>
          <div class="cast-tools">
            <button type="button" class="btn plain chip-btn" id="all-targets-btn" data-act="toggleTargets" aria-pressed="${player.showAllTargets}" title="切换显示全员索敌线（T）">${icon('target', 15)}<span>全部索敌</span></button>
            <span class="hairline"></span>
            <button type="button" class="btn plain chip-btn" id="cast-scope-btn" data-act="toggleCastScope" title="切换单棋施法跳转或全场施法跳转">${player.castScope === 'actor' ? '单棋施法' : '全场施法'}</button>
            <button type="button" class="btn plain chip-btn" id="prev-cast-btn" data-act="castStep" data-value="-1" title="上次施法（[）">${icon('prev', 14)}<span>上次施法</span></button>
            <button type="button" class="btn plain chip-btn" id="next-cast-btn" data-act="castStep" data-value="1" title="下次施法（]）"><span>下次施法</span>${icon('step', 14)}</button>
          </div>
        </div>
        <div class="lane" id="replay-lane">
          <div class="lane-ruler" id="lane-ruler" aria-hidden="true"></div>
          <svg class="lane-curve" id="lane-curve" viewBox="0 0 1000 52" preserveAspectRatio="none" aria-hidden="true"></svg>
          <div class="lane-markers" id="lane-markers" aria-hidden="true"></div>
          <div class="lane-head" id="lane-head" aria-hidden="true"></div>
          <input type="range" aria-label="回放进度" id="progress" min="0" step="1" max="${player.timeline.last}" data-input="seek">
          <output class="lane-hover" id="lane-hover" hidden></output>
        </div>
      </section>
    </div>`;
  mountLinked();
  bindTransportEvents();
  drawMetrics();
  drawCurve();
  drawLog();
  drawFrame();
}

function bindTransportEvents() {
  const secInput = $('#replay-sec');
  if (secInput) {
    secInput.onfocus = (e) => {
      pause();
      e.target.select();
    };
    secInput.onkeydown = (e) => {
      if (e.key === 'Escape') secInput.value = timeStampSec(player.elapsed);
      if (e.key === 'Enter' || e.key === 'Escape') secInput.blur();
    };
    secInput.onblur = () => {
      const raw = secInput.value.trim().replace(',', '.');
      if (/^\d*(?:\.\d*)?$/.test(raw) && raw && Number.isFinite(Number(raw))) {
        const tick = Math.round((Number(raw) * 1000) / state.report.opening.tick_ms);
        seek(tick);
      } else {
        secInput.value = timeStampSec(player.elapsed);
      }
    };
  }
  const range = $('#progress');
  const hover = $('#lane-hover');
  if (range && hover) {
    range.onpointerdown = () => pause();
    range.onpointermove = (e) => {
      const box = range.getBoundingClientRect();
      if (!box.width) return;
      const last = Math.max(1, player.timeline.last);
      const cursor = Math.max(0, Math.min(player.timeline.last, Math.round(((e.clientX - box.left) / box.width) * last)));
      const pos = player.timeline.position(cursor);
      const pt = player.index?.manaSeries[player.focus]?.[pos.frame];
      const ev = (player.index?.byActor[player.focus] || []).find(
        (x) => x.tick === pos.frame && ['cast', 'attack', 'hit', 'death', 'lock'].includes(x.kind)
      );
      const parts = [secs(pos.elapsed)];
      if (pt) {
        if (!pt.born) parts.push('未登场');
        else if (!pt.alive) parts.push('阵亡');
        else if (pt.observable) parts.push(`${pt.mana}/${pt.mana_cap} 法力`);
        else parts.push('无蓝条');
      }
      if (ev) parts.push(eventKindLabels[ev.kind] || ev.kind);
      hover.textContent = parts.join(' · ');
      hover.hidden = false;
      hover.style.left = Math.max(4, Math.min(box.width - hover.offsetWidth - 4, e.clientX - box.left - hover.offsetWidth / 2)) + 'px';
    };
    range.onpointerleave = () => {
      hover.hidden = true;
    };
  }
}

function drawCurve() {
  const curve = $('#lane-curve');
  const marks = $('#lane-markers');
  const ruler = $('#lane-ruler');
  if (!curve || !marks || !ruler) return;
  const endTick = Math.max(1, player.timeline.last);
  const simLast = caps();
  const tickMs = state.report.opening.tick_ms;
  const step = endTick <= 40 ? 4 : endTick <= 100 ? 8 : endTick <= 220 ? 20 : 40;
  let rulerHtml = '';
  for (let t = 0; t < endTick - step * 0.35; t += step) {
    const left = ((100 * t) / endTick).toFixed(3);
    rulerHtml += `<span style="left:${left}%">${(t * tickMs) / 1000}s</span>`;
  }
  ruler.innerHTML = rulerHtml;

  const series = player.index?.manaSeries[player.focus] || [];
  let paths = '';
  let segPath = '',
    segStartX = 0,
    lastX = 0;
  const flush = () => {
    if (!segPath) return;
    paths += `<path class="mana-area" d="${segPath}H${lastX}V52H${segStartX}Z"/>`;
    paths += `<path class="mana-line" d="${segPath}"/>`;
    segPath = '';
  };
  for (let t = 0; t <= simLast && t < series.length; t++) {
    const p = series[t];
    if (!p.observable || p.ratio == null) {
      flush();
      continue;
    }
    const x = +((1000 * t) / endTick).toFixed(2);
    const y = +(48 - 41 * p.ratio).toFixed(2);
    if (!segPath) {
      segPath = `M${x} ${y}`;
      segStartX = x;
    } else {
      segPath += `H${x}V${y}`;
    }
    lastX = x;
  }
  flush();
  curve.innerHTML = paths;

  const seen = new Set();
  const markerHtml = [];
  for (const e of player.index?.byActor[player.focus] || []) {
    if (!['attack', 'cast', 'hit', 'death'].includes(e.kind)) continue;
    const key = e.kind + ':' + e.tick;
    if (seen.has(key)) continue;
    seen.add(key);
    const left = ((100 * e.tick) / endTick).toFixed(3);
    const glyph = e.kind === 'cast' ? '✦' : e.kind === 'death' ? '×' : '';
    markerHtml.push(`<span class="lm lm-${e.kind}" style="left:${left}%">${glyph}</span>`);
  }
  markerHtml.push('<span class="lm lm-sample" id="lane-sample" hidden></span>');
  marks.innerHTML = markerHtml.join('');

  const legend = $('#lane-legend');
  if (legend) {
    const hasMana = series.some((p) => p.observable);
    legend.classList.toggle('passive', !hasMana);
  }
}

function eventDetailText(event) {
  const { source, target, kind, motion: m } = event;
  if (player.logScope === 'actor') {
    if (kind === 'death') return '离场';
    if (kind === 'birth') return '登场';
    if (kind === 'release') return '目标脱离';
    if (kind === 'equipment') return esc(equipmentText(event));
    if (kind === 'move') return m ? `${moveNames[m.kind] || '移动'} ${m.to}` : tileAtCell(event.cell);
    if (kind === 'lock') return esc(actorShortPlain(target));
    if (kind === 'taken') return esc(actorShortPlain(source));
    if (target != null) return esc(actorShortPlain(target));
    return '';
  }
  const from = actorText(source),
    to = actorText(target);
  if (kind === 'death') return from + ' 阵亡';
  if (kind === 'equipment') return from + ' ' + esc(equipmentText(event));
  if (kind === 'birth') return from + ' 登场';
  if (kind === 'move') return m ? `${from} ${moveNames[m.kind] || '位移'} ${m.from}→${m.to}` : `${from} 移动`;
  if (kind === 'lock') return `${from} 锁定 ${to}`;
  if (kind === 'release') return `${from} 失去目标`;
  if (kind === 'cast') return `${from} 施法${target == null ? '' : ' → ' + to}`;
  if (kind === 'stun') return `${from} 控制 ${to}`;
  if (kind === 'attack') return `${from} 普攻 ${to}`;
  return `${from} → ${to}`;
}

function drawLog() {
  const box = $('#events');
  if (!box) return;
  const raw =
    player.logScope === 'actor'
      ? player.index?.byActor[player.focus] || []
      : player.events || [];
  const filtered =
    typeof filterActorEvents === 'function'
      ? filterActorEvents(raw, player.filter)
      : raw.filter((e) => (player.filter === 'key' ? e.key : player.filter === 'all' || e.kind === player.filter));
  player.visible = filtered.map((e, i) => ({ ...e, i }));
  player.activeEvent = -1;
  const schoolCls = (s) => (s === 'physical' ? 'phys' : s === 'true' ? 'true' : 'mag');
  box.innerHTML =
    player.visible
      .map((event) => {
        const isDamage = event.kind === 'hit' || event.kind === 'effect' || event.kind === 'taken';
        const amount = isDamage ? fmt(event.hp_lost + event.absorbed) : '';
        const badge = eventKindLabels[event.kind] || event.kind;
        const crit = isDamage && event.critical ? '!' : '';
        return `<button class="log-entry kind-${event.kind} ${event.tick > player.frame ? 'future' : ''} ${event.tick === player.frame ? 'now' : ''}" ${act('jump', event.i)}
          title="${isDamage ? '跳到此帧并查看逐击伤害明细' : '跳到此帧'}">
          <time>${timeStampSec(timeAt(event.tick))}</time>
          <span class="ev-kind">${esc(badge)}</span>
          <span class="ev-body">${eventDetailText(event)}</span>
          ${amount ? `<b class="ev-num ${schoolCls(event.school)}">${amount}${crit}</b>` : ''}
        </button>`;
      })
      .join('') || empty('没有符合筛选条件的事件');
}

function targetArrow(from, to, primary, side = 'board') {
  if (to == null || !tiles[from] || !tiles[to] || from === to) return '';
  const [x1, y1] = point(from),
    [x2, y2] = point(to);
  const len = Math.hypot(x2 - x1, y2 - y1);
  if (len < 1) return '';
  const vx = (x2 - x1) / len,
    vy = (y2 - y1) / len;
  // Gentle right-hand quadratic curve separates mutual A<->B targets automatically
  // and avoids rigid straight lines stacking over intermediate hexes.
  const nx = -vy,
    ny = vx;
  const bend = primary ? Math.min(22, Math.max(8, len * 0.1)) : Math.min(28, Math.max(12, len * 0.14));
  const cx = (x1 + x2) / 2 + nx * bend,
    cy = (y1 + y2) / 2 + ny * bend;

  const dStart = Math.hypot(cx - x1, cy - y1) || 1;
  const sx = x1 + ((cx - x1) / dStart) * 32,
    sy = y1 + ((cy - y1) / dStart) * 32;

  const dEnd = Math.hypot(x2 - cx, y2 - cy) || 1;
  const ex = (x2 - cx) / dEnd,
    ey = (y2 - cy) / dEnd;
  const tipDist = primary ? 37 : 35;
  const tx = x2 - ex * tipDist,
    ty = y2 - ey * tipDist;
  const w = primary ? 7 : 4.5;
  const bx = tx - ex * (w * 0.9),
    by = ty - ey * (w * 0.9);

  const cls = `${primary ? 'aim-primary' : 'aim-aux'} ${side}`;
  const curve = `M${sx.toFixed(1)} ${sy.toFixed(1)}Q${cx.toFixed(1)} ${cy.toFixed(1)} ${bx.toFixed(1)} ${by.toFixed(1)}`;
  const tip = `M${tx.toFixed(1)} ${ty.toFixed(1)}L${(tx - 1.65 * w * ex - w * ey).toFixed(1)} ${(ty - 1.65 * w * ey + w * ex).toFixed(1)}L${(tx - 1.65 * w * ex + w * ey).toFixed(1)} ${(ty - 1.65 * w * ey - w * ex).toFixed(1)}Z`;
  const under = primary ? `<path d="${curve}" class="${cls} aim-under"/>` : '';
  return `${under}<path d="${curve}" class="${cls} aim-line"/><path d="${tip}" class="${cls} aim-tip"/>`;
}

function replayPawn(m, cell, selected, isTarget, frame, casting, attacking) {
  const [x, y] = point(cell);
  const uri = m.id ? artLibrary.uri('hero', m.id) : null;
  const short = (m.name || '?').slice(0, 2);
  const totalHp = Math.max(frame.max_hp, frame.hp + frame.shield, 1);
  const hpW = 54 * limit(frame.hp / totalHp, 0, 1);
  const shW = 54 * limit(frame.shield / totalHp, 0, 1);
  const mpW = frame.mana_cap > 0 ? 54 * limit(frame.mana / frame.mana_cap, 0, 1) : 0;
  const stars = Array.from(
    { length: m.star || 0 },
    (_, i) =>
      `<path d="${starMark}" class="rank-star" transform="translate(${(i - (m.star - 1) / 2) * 10} -31) scale(0.85)"/>`
  ).join('');
  const activeGear = (state.report.replay.equipment || []).filter((e) => e.actor === m.actor && e.tick <= player.frame);
  const gearList = gearAt(m.items || [], activeGear);
  const dots = gearList
    .slice(0, 3)
    .map((_, i) => `<rect class="pawn-dot" x="28" y="${-12 + i * 10}" width="6.5" height="6.5" rx="1.5"/>`)
    .join('');
  const title = `${team[m.side]} ${m.shortName || m.name} · ${tileAtCell(cell)} · 生命 ${fmt(frame.hp)}/${fmt(frame.max_hp)}${frame.shield ? ' (+' + fmt(frame.shield) + '护盾)' : ''}${frame.mana_cap > 0 ? ` · 法力 ${frame.mana}/${frame.mana_cap}` : ''}`;
  const cls = [
    'rpawn',
    m.side,
    selected ? 'selected' : '',
    isTarget ? 'targeted' : '',
    casting ? 'casting' : '',
    attacking ? 'attacking' : '',
  ]
    .filter(Boolean)
    .join(' ');
  return `<g transform="translate(${x} ${y})" data-actor="${m.actor}" data-cell="${cell}" class="${cls}"
    ${act('focusActor', m.actor)} role="button" tabindex="0" aria-label="${esc(title)}"><title>${esc(title)}</title>
    ${selected ? '<circle class="rpawn-select" r="37"/>' : ''}
    ${isTarget ? '<circle class="rpawn-target" r="35"/>' : ''}
    ${casting ? '<circle class="rpawn-cast" r="36"/>' : ''}
    <circle class="rpawn-bg" r="31"/>
    ${
      uri
        ? `<g clip-path="url(#pawn-circle)"><image href="${uri}" x="-32" y="-32" width="64" height="64" preserveAspectRatio="xMidYMid slice"/></g>`
        : `<text class="rpawn-fallback" y="5">${esc(short)}</text>`
    }
    <circle class="rpawn-ring" r="31"/>
    ${m.star > 1 ? `<g class="rpawn-stars"><rect x="${-m.star * 6}" y="-37" width="${m.star * 12}" height="11" rx="4"/>${stars}</g>` : ''}
    ${dots}
    <g class="rpawn-bars" transform="translate(-28 24)">
      <rect class="rbar-frame" x="-1.5" y="-1.5" width="57" height="${frame.mana_cap > 0 ? 12.5 : 8}" rx="2.5"/>
      <rect class="rbar-track" x="0" y="0" width="54" height="5" rx="1"/>
      <rect class="rbar-hp" x="0" y="0" width="${hpW.toFixed(1)}" height="5" rx="1"/>
      ${shW > 0.2 ? `<rect class="rbar-shield" x="${hpW.toFixed(1)}" y="0" width="${Math.min(54 - hpW, shW).toFixed(1)}" height="5" rx="1"/>` : ''}
      ${
        frame.mana_cap > 0
          ? `<rect class="rbar-track" x="0" y="6.2" width="54" height="3.5" rx="1"/>
             <rect class="rbar-mp" x="0" y="6.2" width="${mpW.toFixed(1)}" height="3.5" rx="1"/>`
          : ''
      }
    </g>
  </g>`;
}

function drawMap() {
  const actors = currentSnapshot().actors;
  const focused = actors[player.focus];
  const primaryTarget = focused?.hp > 0 ? focused.target : null;
  const launches = player.index?.launchesByTick[player.frame] || new Set();
  const casts = player.index?.castsByTick[player.frame] || new Set();

  // Pawns
  const markersEl = $('.replay-arena .markers');
  if (markersEl) {
    markersEl.innerHTML = actors
      .map((v, i) => {
        const born = player.index?.bornByActor[i] ?? 0;
        if (player.frame < born || v.hp <= 0) return '';
        return replayPawn(
          player.actors[i],
          v.cell,
          player.focus === i,
          primaryTarget === i,
          v,
          casts.has(i),
          launches.has(i)
        );
      })
      .join('');
  }

  // Auxiliary target arrows sit UNDER pawns so they never slice across portraits.
  const auxEl = $('.replay-arena .aux-traces');
  if (auxEl) {
    let aux = '';
    if (player.showAllTargets) {
      for (let i = 0; i < actors.length; i++) {
        if (i === player.focus) continue;
        const a = actors[i];
        const t = a?.hp > 0 && a.target != null ? actors[a.target] : null;
        if (t?.hp > 0) aux += targetArrow(a.cell, t.cell, false, player.actors[i]?.side || 'board');
      }
    }
    auxEl.innerHTML = aux;
  }

  // Primary target arrow sits cleanly ABOVE pawns for the selected unit only.
  const tracesEl = $('.replay-arena .map-traces');
  if (tracesEl) {
    let primary = '';
    if (focused?.hp > 0 && primaryTarget != null && actors[primaryTarget]?.hp > 0) {
      primary = targetArrow(focused.cell, actors[primaryTarget].cell, true, player.actors[player.focus]?.side || 'board');
    }
    tracesEl.innerHTML = primary;
  }

  // Floating impact numbers for hits involving the focused unit on this exact tick
  const impactEl = $('.replay-arena .impact-layer');
  if (impactEl) {
    const totals = new Map();
    for (const h of player.byTick[player.frame] || []) {
      if (h.source !== player.focus && h.target !== player.focus) continue;
      const amt = h.hp_lost + h.absorbed;
      if (amt <= 0) continue;
      totals.set(h.target, (totals.get(h.target) || 0) + amt);
    }
    let html = '';
    for (const [dst, amt] of totals) {
      const a = actors[dst];
      if (!a || !tiles[a.cell]) continue;
      const [x, y] = point(a.cell);
      const cls = dst === player.focus ? 'impact-in' : 'impact-out';
      html += `<text class="impact-num ${cls}" x="${x}" y="${y - 40}">${fmt(amt)}</text>`;
    }
    impactEl.innerHTML = html;
  }
}

function drawSquads() {
  const host = $('#squads-view');
  if (!host) return;
  const snap = currentSnapshot().actors;
  const focusedTarget = snap[player.focus]?.hp > 0 ? snap[player.focus].target : null;
  const renderSide = (sideKey) => {
    const units = player.actors.filter((m) => m.side === sideKey);
    const present = units.filter((m) => player.frame >= (player.index?.bornByActor[m.actor] ?? 0));
    const alive = present.filter((m) => snap[m.actor]?.hp > 0).length;
    const rows = units
      .map((m) => {
        const born = player.index?.bornByActor[m.actor] ?? 0;
        if (player.frame < born && player.focus !== m.actor) return '';
        const a = snap[m.actor];
        const dead = !a || a.hp <= 0 || player.frame < born;
        const total = Math.max(a?.max_hp || 1, (a?.hp || 0) + (a?.shield || 0));
        const hpPct = dead ? 0 : limit((a.hp / total) * 100, 0, 100);
        const shPct = dead ? 0 : limit((a.shield / total) * 100, 0, 100 - hpPct);
        const mpPct = !dead && a.mana_cap > 0 ? limit((a.mana / a.mana_cap) * 100, 0, 100) : 0;
        const mpText =
          player.frame < born
            ? '待登场'
            : dead
              ? '离场'
              : a.mana_cap > 0
                ? `<b>${a.mana}</b><small>/${a.mana_cap}</small>`
                : '<small>—</small>';
        const uri = m.id ? artLibrary.uri('hero', m.id) : null;
        const cls = [
          'squad-row',
          sideKey,
          player.focus === m.actor ? 'chosen' : '',
          focusedTarget === m.actor ? 'targeted' : '',
          dead ? 'down' : '',
        ]
          .filter(Boolean)
          .join(' ');
        return `<button class="${cls}" ${act('focusActor', m.actor)} aria-pressed="${player.focus === m.actor}">
          <span class="sq-face">${uri ? `<img src="${uri}" alt="" draggable="false">` : esc((m.name || '?').slice(0, 2))}</span>
          <span class="sq-info">
            <span class="sq-title"><span class="sq-name">${esc(m.shortName || m.name)}</span><span class="sq-mp">${mpText}</span></span>
            <span class="sq-tracks">
              <span class="sq-hp"><i style="width:${hpPct.toFixed(1)}%"></i><i class="sq-sh" style="width:${shPct.toFixed(1)}%"></i></span>
              <span class="sq-mana"><i style="width:${mpPct.toFixed(1)}%"></i></span>
            </span>
          </span>
        </button>`;
      })
      .join('');
    return `<section class="squad-group ${sideKey}">
      <div class="squad-head"><h2>${team[sideKey]}</h2><span>${alive}/${present.length}</span><span class="sq-mp-hd">法力</span></div>
      <div class="squad-list scroll">${rows}</div>
    </section>`;
  };
  host.innerHTML = renderSide('board') + renderSide('opponent');
}

function drawMetrics() {
  const tabs = $('#score-tabs');
  if (!tabs) return;
  tabs.innerHTML = Object.entries(metricNames)
    .map(([k, label]) => btn('metric', label, '', 'seg-item ' + (player.display === k ? 'active' : ''), k))
    .join('');
  const foot = $('#rank-foot');
  if (foot) {
    foot.textContent = {
      damage: '累计输出含破盾，不含过量伤害',
      taken: '累计承伤含护盾吸收',
      hp: '累计对生命造成的实际伤害',
      shield: '累计被目标护盾吸收的伤害',
    }[player.display];
  }
}

function drawRanking() {
  const box = $('#ranking-rows');
  if (!box) return;
  const list = player.actors
    .filter((m) => player.side === 'all' || m.side === player.side)
    .map((m) => ({
      ...m,
      value: player.scores[player.frame][m.actor][player.display],
    }))
    .sort((a, b) => b.value - a.value);
  const peak = Math.max(1, list[0]?.value || 0);
  box.innerHTML = list
    .map(
      (
        m
      ) => `<button class="rank-row ${m.side} ${player.focus === m.actor ? 'chosen' : ''}" ${act('focusActor', m.actor)}>
    <span class="row spread"><span>${artTag('hero', m.id, '<i></i>')}${esc(m.shortName || m.name)} <small>${esc(m.at)}</small></span><b>${fmt(m.value)}</b></span>
    <span class="bar"><i style="width:${(m.value / peak) * 100}%"></i></span></button>`
    )
    .join('');
}

function drawDetail() {
  const host = $('#actor-detail');
  if (!host) return;
  const i = player.focus,
    unit = player.actors[i],
    a = currentSnapshot().actors[i],
    sc = player.scores[player.frame][i] || { damage: 0, taken: 0, hp: 0, shield: 0, casts: 0 };
  const born = player.index?.bornByActor[i] ?? 0;
  const unborn = player.frame < born;
  const dead = unborn || !a || a.hp <= 0;
  const status = unborn ? '待登场' : dead ? '阵亡' : actionText[a.action] || a.action;
  const loc = unborn ? '待登场' : dead ? '离场' : tileAtCell(a.cell);
  const uri = unit.id ? artLibrary.uri('hero', unit.id) : null;
  const starsText = unit.star ? '★'.repeat(unit.star) : '';
  const totalHp = Math.max(a.max_hp, a.hp + a.shield, 1);
  const hpPct = dead ? 0 : limit((a.hp / totalHp) * 100, 0, 100);
  const shPct = dead ? 0 : limit((a.shield / totalHp) * 100, 0, 100 - hpPct);
  const mpPct = !dead && a.mana_cap > 0 ? limit((a.mana / a.mana_cap) * 100, 0, 100) : 0;

  const active = (state.report.replay.equipment || []).filter((e) => e.actor === i && e.tick <= player.frame);
  const gearHtml = gearAt(unit.items || [], active)
    .map((id) => `<span class="gear-chip">${artTag('item', id)}${esc(items.get(id).name)}</span>`)
    .join('');

  host.innerHTML = `<div class="focus-head ${unit.side}">
      <span class="focus-face">${uri ? `<img src="${uri}" alt="" draggable="false">` : esc((unit.name || '?').slice(0, 2))}</span>
      <div class="focus-meta">
        <div class="row gap8"><h2>${esc(unit.name)}</h2>${starsText ? `<span class="focus-stars">${starsText}</span>` : ''}</div>
        <p><span class="${unit.side}">${team[unit.side]}</span> · ${esc(actorRole(unit))} · <b>${esc(loc)}</b> · ${esc(status)}</p>
      </div>
    </div>
    <div class="focus-vitals ${unit.side}">
      <div class="vital-row">
        <div class="row spread"><span>生命${a.shield > 0 ? ` <small class="sh-tag">+${fmt(a.shield)} 护盾</small>` : ''}</span><b>${fmt(a.hp)} <small>/ ${fmt(a.max_hp)}</small></b></div>
        <span class="vbar"><i class="vbar-hp" style="width:${hpPct.toFixed(1)}%"></i><i class="vbar-sh" style="width:${shPct.toFixed(1)}%"></i></span>
      </div>
      <div class="vital-row">
        <div class="row spread"><span>法力</span><b>${a.mana_cap > 0 ? `${a.mana} <small>/ ${a.mana_cap}</small>` : '<small>被动无蓝条</small>'}</b></div>
        <span class="vbar"><i class="vbar-mp" style="width:${mpPct.toFixed(1)}%"></i></span>
      </div>
      <div class="focus-sums">
        <span><small>输出</small><b>${fmt(sc.damage)}</b></span>
        <span><small>承伤</small><b>${fmt(sc.taken)}</b></span>
        <span><small>施法</small><b>${sc.casts ?? 0}</b></span>
      </div>
    </div>
    <div class="focus-gear">${gearHtml || '<span class="hint">无装备</span>'}</div>`;

  // Target Lock button
  const lockBtn = $('#lock-on');
  if (lockBtn) {
    const tIdx = !dead && a.target != null ? a.target : null;
    const tUnit = tIdx != null ? player.actors[tIdx] : null;
    const tSnap = tIdx != null ? currentSnapshot().actors[tIdx] : null;
    lockBtn.disabled = !tUnit;
    if (tUnit) {
      const tUri = tUnit.id ? artLibrary.uri('hero', tUnit.id) : null;
      lockBtn.innerHTML = `${icon('target', 15)}<span class="lock-lbl">索敌</span>
        <span class="lock-face">${tUri ? `<img src="${tUri}" alt="" draggable="false">` : esc((tUnit.name || '?').slice(0, 2))}</span>
        <b>${esc(tUnit.shortName || tUnit.name)}</b><small>${esc(tSnap?.hp > 0 ? tileAtCell(tSnap.cell) : '离场')}</small>`;
      lockBtn.title = '点击切换追踪 ' + (tUnit.shortName || tUnit.name);
    } else {
      lockBtn.innerHTML = `${icon('target', 15)}<span class="lock-lbl">索敌</span><b>无目标</b>`;
      lockBtn.title = '';
    }
  }
}

function followLog() {
  const box = $('#events');
  if (!box) return;
  let lastIdx = -1;
  for (let i = 0; i < player.visible.length; i++) {
    const ev = player.visible[i];
    const row = box.children[i];
    if (!row) continue;
    if (ev.tick <= player.frame) lastIdx = i;
    row.classList.toggle('future', ev.tick > player.frame);
    row.classList.toggle('now', ev.tick === player.frame);
  }
  if (lastIdx === player.activeEvent) return;
  player.activeEvent = lastIdx;
  const el = box.children[Math.max(0, lastIdx)];
  if (!el || (box.matches(':hover') && !player.active)) return;
  const top = el.offsetTop;
  if (top + el.offsetHeight > box.scrollTop + box.clientHeight || top < box.scrollTop) {
    box.scrollTop = Math.max(0, top - box.clientHeight * 0.45);
  }
}

function drawPlay() {
  const btnEl = $('.play-btn');
  if (!btnEl) return;
  const end = player.cursor >= player.timeline.last;
  btnEl.innerHTML = icon(player.active ? 'pause' : end ? 'replay' : 'play', 18);
  btnEl.setAttribute('aria-label', player.active ? '暂停' : end ? '重新播放' : '播放');
}

function drawTransport() {
  const endTick = Math.max(1, player.timeline.last);
  const pctLeft = (100 * player.cursor) / endTick;
  const progress = $('#progress');
  if (progress) progress.value = player.cursor;
  const head = $('#lane-head');
  if (head) head.style.left = pctLeft.toFixed(3) + '%';
  const secInput = $('#replay-sec');
  if (secInput && document.activeElement !== secInput) secInput.value = timeStampSec(player.elapsed);
  const sample = $('#lane-sample');
  if (sample) {
    const pt = player.index?.manaSeries[player.focus]?.[player.frame];
    sample.hidden = !pt || !pt.observable || pt.ratio == null;
    if (!sample.hidden) {
      sample.style.left = pctLeft.toFixed(3) + '%';
      sample.style.bottom = ((100 * (4 + 41 * pt.ratio)) / 52).toFixed(2) + '%';
    }
  }
  const prevCast = $('#prev-cast-btn');
  const nextCast = $('#next-cast-btn');
  if (prevCast && nextCast && player.index && typeof stepCast === 'function') {
    const opts = { mode: player.castScope, actor: player.focus };
    prevCast.disabled = !stepCast(player.index, player.cursor, -1, opts);
    nextCast.disabled = !stepCast(player.index, player.cursor, 1, opts);
  }
  const allBtn = $('#all-targets-btn');
  if (allBtn) allBtn.setAttribute('aria-pressed', String(player.showAllTargets));
  const scopeBtn = $('#cast-scope-btn');
  if (scopeBtn) scopeBtn.textContent = player.castScope === 'actor' ? '单棋施法' : '全场施法';
}

function drawFrame() {
  const end = player.frame >= caps();
  const alive = (side) =>
    player.actors.filter((m, i) => m.side === side && currentSnapshot().actors[i].hp > 0).length;
  const enemyEl = $('#enemy-left');
  if (enemyEl) enemyEl.textContent = '对方 ' + alive('opponent') + ' 存活';
  const alliesEl = $('#allies-left');
  if (alliesEl) alliesEl.textContent = '我方 ' + alive('board') + ' 存活';
  const verdict = $('#verdict');
  if (verdict) {
    verdict.textContent = end
      ? outcomeName(state.report.outcome)
      : player.frame
        ? '第 ' + player.frame + ' 帧'
        : '开局';
    verdict.className = end ? state.report.outcome : '';
  }
  drawLinked();
  drawPlay();
  drawTransport();
  drawMap();
  if (player.leftTab === 'squads') drawSquads();
  else drawRanking();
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
  const jumpLaunch =
    e.trigger !== 'effect' && e.launched != null && e.launched < e.tick
      ? btn('jumpTick', `回到出手时点 ${secs(timeAt(e.launched))}`, 'back', 'btn soft', e.launched)
      : '';
  dialog(
    '命中明细',
    `<h3>${actorText(e.source)} → ${actorText(e.target)}</h3>
    <div class="breakdown">${rows.map(([label, v]) => `<div class="row spread"><span>${label}</span><b>${esc(v)}</b></div>`).join('')}</div>`,
    jumpLaunch + btn('close', '关闭'),
    'narrow'
  );
}
actions.jumpTick = (v) => {
  if (modal.open) modal.close();
  seek(Number(v));
};
actions.play = () => (player.active ? pause() : play());
actions.frame = (v) => seek(player.cursor + Number(v));
inputs.seek = (el) => seek(Number(el.value));
changes.speed = (el) => {
  const was = player.active;
  pause();
  player.speed = +el.value;
  if (was) play();
};
actions.toggleTargets = () => {
  player.showAllTargets = !player.showAllTargets;
  drawTransport();
  drawMap();
};
actions.toggleCastScope = () => {
  player.castScope = player.castScope === 'actor' ? 'all' : 'actor';
  drawTransport();
};
actions.castStep = (v) => {
  const dir = +v > 0 ? 1 : -1;
  let next = null;
  if (player.index && typeof stepCast === 'function') {
    next = stepCast(player.index, player.cursor, dir, { mode: player.castScope, actor: player.focus });
  } else {
    const casts = state.report.replay.casts;
    const hit = dir > 0 ? casts.find((c) => c.tick > player.cursor) : casts.findLast((c) => c.tick < player.cursor);
    if (hit) next = { tick: hit.tick, actor: hit.source };
  }
  if (!next) {
    pause();
    const prefix = player.castScope === 'actor' ? `${actorShortPlain(player.focus)} ` : '';
    return notify(prefix + (dir > 0 ? '之后没有施法记录' : '之前没有施法记录'));
  }
  if (player.castScope === 'all' && next.actor !== player.focus) {
    player.focus = next.actor;
    drawCurve();
    drawLog();
  }
  seek(next.tick);
};
actions.focusActor = (v) => {
  const next = +v;
  if (!Number.isInteger(next) || !player.actors[next]) return;
  player.focus = next;
  drawCurve();
  if (player.logScope === 'actor') drawLog();
  drawFrame();
};
actions.focusTarget = () => {
  const a = currentSnapshot().actors[player.focus];
  if (a?.hp > 0 && a.target != null) actions.focusActor(a.target);
};
actions.leftTab = (v) => {
  player.leftTab = v;
  const sq = $('#squads-view'),
    rk = $('#ranking-view');
  if (sq) sq.hidden = v !== 'squads';
  if (rk) rk.hidden = v !== 'ranking';
  for (const b of document.querySelectorAll('#left-tabs .seg-item')) {
    b.classList.toggle('active', b.dataset.value === v);
  }
  if (v === 'squads') drawSquads();
  else drawRanking();
};
actions.logScope = (v) => {
  player.logScope = v;
  for (const b of document.querySelectorAll('#log-scope-tabs .seg-item')) {
    b.classList.toggle('active', b.dataset.value === v);
  }
  drawLog();
  followLog();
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
  const e = player.visible[+v];
  if (!e) return;
  seek(e.tick);
  if (e.kind === 'hit' || e.kind === 'effect' || e.kind === 'taken') hitDetail(e);
};
actions.summary = () => {
  const { outcome, duration_ms, scores, summons, opening } = state.report;
  const row = (s, i) => `<tr><td>${actorText(i)}</td><td>${fmt(s.damage)}</td>
    <td>${fmt(s.hp_damage)}</td><td>${fmt(s.shield_damage)}</td><td>${fmt(s.taken_hp)}</td><td>${fmt(s.absorbed)}</td>
    <td>${s.casts}</td><td>${s.first_cast_ms == null ? '—' : `<button class="text-link" ${act('jumpMs', s.first_cast_ms)}>${secs(s.first_cast_ms)}</button>`}</td></tr>`;
  const extra = summons.length
    ? `<p class="hint">召唤物：${summons.map((s) => `${team[s.side]} ${summonNames[s.name] || s.name}`).join('，')}</p>`
    : '';
  dialog(
    '终局战报',
    `<div class="verdict-bar ${outcome}"><b>${outcomeName(outcome)}</b><span>用时 ${secs(duration_ms)} · ${opening.assumptions[0] || ''}</span></div>
    <div class="table-wrap"><table class="data"><thead><tr><th>单位</th><th>总输出</th><th>实扣血</th><th>破盾</th><th>承伤</th><th>护盾吸收</th><th>施法</th><th>首施</th></tr></thead>
    <tbody>${scores.map(row).join('')}</tbody></table></div>${extra}
    ${opening.assumptions.length ? `<ul class="notes">${opening.assumptions.map((t) => `<li>${esc(t)}</li>`).join('')}</ul>` : ''}`,
    btn('exportReplay', '导出 JSON', 'download') + btn('close', '关闭'),
    'wide'
  );
};
actions.jumpMs = (v) => {
  modal.close();
  seek(Math.round(+v / state.report.opening.tick_ms));
};

// Replay-specific shortcuts (`[`, `]`, `T`, `Home`, `End`) scoped cleanly inside playback.js.
if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
  document.addEventListener('keydown', (e) => {
    if (state.page !== 'replay' || !state.report || state.busy || modal.open) return;
    if (e.target?.closest?.('input,textarea,select,video')) return;
    const key = e.key.toLowerCase();
    if (key === '[') {
      e.preventDefault();
      actions.castStep(-1);
    } else if (key === ']') {
      e.preventDefault();
      actions.castStep(1);
    } else if (key === 't') {
      e.preventDefault();
      actions.toggleTargets();
    } else if (key === 'home') {
      e.preventDefault();
      seek(0);
    } else if (key === 'end') {
      e.preventDefault();
      seek(player.timeline.last);
    }
  });
}
