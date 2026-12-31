// Paired comparisons use identical seeds and keep their own frozen A/B requests.
const lab = { base: '', side: 'board', group: 'after' };
function getBase(key) {
  if (key === 'fixed') return state.baseline;
  const [kind, index] = key.split(':');
  return kind === 'preset' ? data.presets[+index] : kind === 'saved' ? state.saved[+index] : null;
}
function baselineChoices() {
  const choice = (o, key, suffix = '') => opt(key, o.name + suffix, lab.base);
  return (
    opt('', '仅推演当前方案', lab.base) +
    (state.baseline ? choice(state.baseline, 'fixed', '（已固定）') : '') +
    state.saved.map((p, i) => choice(p, 'saved:' + i, '（本地）')).join('') +
    data.presets.map((p, i) => choice(p, 'preset:' + i, '（示例）')).join('')
  );
}
function startLab() {
  lab.base = state.baseline ? 'fixed' : '';
  if (!lab.base && state.name === data.presets[0].name) lab.base = 'preset:1';
  state.experiment = null;
  renderPage();
  if (state.request.board.length && state.request.opponent.length) return compute();
}
function runCount(id = 'runs') {
  return `<label>模拟局数<input type="number" min="1" max="${data.max_runs}" value="${state.runs}" id="${id}" data-input="${id === 'runs' ? 'count' : ''}" required></label>`;
}
function renderLab() {
  main.innerHTML = `<div class="heading"><div><h1>方案对比</h1>
     <small>固定双方开局，使用相同的种子序列对照胜负和输出</small></div>
    <div class="row gap8">${state.experiment ? btn('exportLab', '导出统计', 'download') : ''}${btn('backToEdit', '调整阵容', 'board')}</div></div>
    <section class="panel settings lab-settings">
    <label>基准方案 A<select id="base" data-change="base">${baselineChoices()}</select></label>
    <div class="lab-name"><small>当前方案 B</small><b>${esc(state.name)}</b></div>
    ${runCount()}
    <div class="lab-name"><small>起始种子</small><b>${state.request.seed}</b></div>
    ${btn('compute', '运行推演', 'play', 'btn primary')}</section>
    <section id="results"></section>`;
  drawExperiment();
}
function compareDelta(pair) {
  const v = pair.board_win_rate_delta * 100;
  const diff = pair.transitions.slice(1).reduce((n, r) => n + r[0], 0);
  const lost = pair.transitions[0].slice(1).reduce((n, c) => n + c, 0);
  return `<div class="callout"><div><span>我方胜率变化</span> <b>${sign(v)}${v.toFixed(1)}</b> 个百分点</div>
    <div>${pair.before.runs} 对中，${diff} 局转为胜利，${lost} 局失去胜利</div>
    ${pair.first_outcome_change_seed != null ? btn('pairReplay', '查看首个变化局', 'film', 'btn', pair.first_outcome_change_seed) : ''}</div>`;
}
function countOutcome(run) {
  const t = run.totals;
  return [t.board_wins, t.opponent_wins, t.double_ko, t.timeout];
}
function summary(run, label, which, canReplay = true) {
  const counts = countOutcome(run);
  const chips = run.outcome_order
    .map((key, i) => {
      const seed = run.totals.first_seed_by_outcome[i];
      const enabled = canReplay && seed != null;
      return `<button class="freq ${key}" ${enabled ? act('seedReplay', which + ':' + seed) : 'disabled'}
       title="${enabled ? '回放种子 ' + seed : outcomes[key]}"><i></i>${outcomes[key]} <b>${fmt(counts[i])}</b>${enabled ? icon('play', 10) : ''}</button>`;
    })
    .join('');
  return `<div class="panel sample">
     <div class="row spread"><h3>${esc(label)}</h3><span class="muted">${run.runs} 局</span></div>
     <div class="row spread sample-values">
        <div><small>我方模拟胜率</small><strong>${pct(run.board_win_rate)}</strong></div>
        <div><small>平均用时</small><b>${secs(run.mean_duration_ms)}</b></div>
     </div>
     <div class="strip">${run.outcome_order.map((key, i) => `<span class="${key}" style="width:${(counts[i] / run.runs) * 100}%"></span>`).join('')}</div>
     <div class="frequencies">${chips}</div></div>`;
}
function transitions(pair) {
  return `<div class="panel matrix"><h3>胜负变化</h3><p class="hint">行是基准 A，列是当前 B。点击局数回看同一种子。</p>
     <div class="table-scroll"><table><thead><tr><th>A ↓ / B →</th>${pair.outcome_order.map((o) => `<th>${outcomes[o]}</th>`).join('')}</tr></thead>
     <tbody>${pair.transitions
       .map(
         (row, i) =>
           `<tr><th>${outcomes[pair.outcome_order[i]]}</th>${row
             .map((n, j) => {
               const seed = pair.first_seed_by_transition[i][j];
               return `<td>${seed == null ? '—' : btn('pairReplay', fmt(n), '', 'change-cell ' + (i === j ? 'same' : j === 0 ? 'win' : i === 0 ? 'loss' : ''), seed, `title="查看种子 ${seed}"`)}</td>`;
             })
             .join('')}</tr>`
       )
       .join('')}</tbody></table></div></div>`;
}
function actorStatistics(batch, group, side) {
  const units = allUnits(batch.opening);
  const members = [...batch.opening[side]].sort(
    (a, b) => batch.mean_damage_by_actor[b.actor] - batch.mean_damage_by_actor[a.actor]
  );
  const top = Math.max(1, ...members.map((m) => batch.mean_damage_by_actor[m.actor]));
  return `<div class="row spread wrap gap8"><h3>棋子表现</h3><div class="row gap8">
    ${state.experiment?.before ? `<div class="seg">${['before', 'after'].map((id, i) => btn('labGroup', i ? '当前 B' : '基准 A', '', 'seg-item ' + (group === id ? 'active' : ''), id)).join('')}</div>` : ''}
    <div class="seg">${sides.map((s) => btn('labSide', team[s], '', 'seg-item ' + (s === side ? 'active' : ''), s)).join('')}</div>
    </div></div>
    <div class="table-scroll"><table class="actors-table">
      <thead><tr><th>棋子</th><th>平均输出</th><th>存活率</th><th>首施均时</th><th>施法率</th><th>最常首攻</th></tr></thead>
      <tbody>${members
        .map((m) => {
          const id = m.actor,
            a = batch.totals.actors[id],
            damage = batch.mean_damage_by_actor[id];
          const choices = Object.entries(a.first_attack_targets).map(([i, n]) => [memberLabel(units[+i]), n]);
          if (a.first_attack_summon) choices.push(['召唤物', a.first_attack_summon]);
          choices.sort((x, y) => y[1] - x[1]);
          const tip = choices.map(([title, n]) => title + ' ' + n + ' 局').join('，');
          return `<tr><td><b class="${side}">${esc(m.name)}</b> <small>${m.at}</small></td>
          <td><div class="row gap8"><span class="bar ${side}"><i style="width:${(damage / top) * 100}%"></i></span><b>${fmt(damage)}</b></div></td>
          <td>${pct(a.survived / batch.runs)}</td><td>${secs(batch.mean_first_cast_ms_by_actor[id])}</td>
          <td>${pct(a.cast_runs / batch.runs)}</td>
          <td title="${esc(tip)}">${choices.length ? esc(choices[0][0]) + ' <small>' + pct(choices[0][1] / batch.runs) + '</small>' : '—'}</td></tr>`;
        })
        .join('')}</tbody></table></div>
      <p class="hint">首施只统计成功施法的局。首攻指首次发起普攻，目标比例以所有模拟局为分母。输出含破盾。</p>`;
}
function diffSummary(a, b) {
  const changes = [];
  const same = (x, y) => JSON.stringify(x) === JSON.stringify(y);
  for (const s of sides) {
    const left = a[s],
      right = b[s];
    const names = (x) => x.map((m) => m.id);
    const text = (m, detail) => changes.push(`${team[s]} ${m.name} · ${detail}`);
    if (!same(names(left), names(right))) {
      changes.push(team[s] + '的阵容成员或顺序有变化');
    } else
      for (const [i, m] of left.entries()) {
        const n = right[i];
        if (m.at !== n.at) text(m, m.at + ' → ' + n.at);
        if (m.star !== n.star) text(m, m.star + '星 → ' + n.star + '星');
        const gear = (u) => u.items.map((id) => items.get(id).name).join('、') || '无装备';
        if (!same(m.items, n.items)) text(m, gear(m) + ' → ' + gear(n));
        if (!same(m.timed_items || [], n.timed_items || [])) text(m, '中途穿装有变化');
      }
  }
  for (const [key, label] of Object.entries({
    profile: '规则版本',
    round: '回合',
    through_width_permille: '技能宽度',
    kennen_block: '凯南减伤实验',
    board_options: '我方条件',
    opponent_options: '对方条件',
    augments: '我方强化',
    opponent_augments: '对方强化',
  })) {
    if (!same(a.request[key], b.request[key])) changes.push(label + '有变化');
  }
  return changes.length ? changes.join('　/　') : '两套开局一致，可调整阵容或更换基准后重算';
}
function drawExperiment() {
  const el = $('#results'),
    p = state.experiment;
  if (!p) {
    el.innerHTML = empty('选择基准或仅推演当前阵容，然后点击运行推演');
    return;
  }
  const before = p.before,
    after = p.after || p;
  el.innerHTML = `${before ? compareDelta(p) : ''}<div class="result-grid">
    ${before ? summary(before, 'A · ' + state.baseName, 'before') : ''}
    ${summary(after, (before ? 'B · ' : '') + state.name, 'after')}</div>
    ${before ? `<p class="diff-line">${esc(diffSummary(before.opening, after.opening))}</p>` : ''}
    <div class="analysis-grid ${before ? '' : 'single'}">
    <div class="panel table-panel" id="performance">${actorStatistics(p[lab.group] || after, lab.group, lab.side)}</div>
    ${before ? transitions(p) : ''}</div>`;
}
async function compute() {
  ensureReady();
  const count = numberField('runs', 1, data.max_runs, '模拟局数');
  if (state.request.seed + count - 1 > 4294967295) throw Error('种子范围超限，请调低起始值或局数');
  const baseline = getBase($('#base').value);
  return task(async () => {
    const after = state.request;
    $('#results').innerHTML = empty('正在推演 ' + fmt(count) + ' 局…');
    state.experiment = null;
    if (player.context) state.report = null;
    try {
      if (baseline) {
        const before = { ...clone(baseline.request), seed: after.seed };
        state.experiment = await api('compare', { before, after, runs: count });
        state.baseName = baseline.name;
      } else state.experiment = await api('sample', { request: after, runs: count });
      state.runs = count;
      lab.group = 'after';
      renderLab();
    } catch (err) {
      drawExperiment();
      throw err;
    }
  });
}
actions.compute = compute;
function clearStudy() {
  state.experiment = null;
  if (player.context) state.report = null;
  drawExperiment();
  $('[data-act="exportLab"]')?.remove();
}
changes.base = (el) => {
  lab.base = el.value;
  clearStudy();
};
inputs.count = clearStudy;
actions.labSide = (v) => {
  lab.side = v;
  drawExperiment();
};
actions.labGroup = (v) => {
  lab.group = v;
  drawExperiment();
};
actions.exportLab = () => download('多局推演-' + state.name, state.experiment);
function replaySeed(key, seed, cursor = null) {
  const p = state.experiment;
  const request = { ...(p[key] || p).opening.request, seed };
  const label = key === 'before' ? 'A · ' + state.baseName : (p.before ? 'B · ' : '') + state.name;
  return loadReplay(request, label, false, p.before ? { current: key, seed } : null, cursor);
}
actions.seedReplay = (v) => {
  const [key, seed] = v.split(':');
  return replaySeed(key, +seed);
};
actions.pairReplay = (v) => replaySeed('before', +v);
actions.switchCase = () => {
  pause();
  if (player.context.layout) {
    return layoutReplay(player.context.current === 'before' ? 'after' : 'before', player.context.seed, {
      frame: player.frame,
      unit: player.actors[player.focus],
    });
  }
  return replaySeed(player.context.current === 'before' ? 'after' : 'before', player.context.seed, {
    frame: player.frame,
    unit: player.actors[player.focus],
  });
};

// Verification uses a separate, frozen pre-fight request. A media file never enters a request.
const evidence = {
  dirty: false,
  url: null,
  node: null,
  start: null,
  name: '',
  source: null,
  duration: '',
  outcome: '',
  rows: [],
  health: [],
  report: null,
};
function clearEvidence() {
  Object.assign(evidence, {
    dirty: false,
    start: null,
    duration: '',
    outcome: '',
    rows: [],
    health: [],
    report: null,
    source: null,
  });
}
function renderActual() {
  const frozen = state.metrics;
  const opening = frozen?.request || state.request;
  const clip = frozen?.recording && data.observations.clips[frozen.recording.clip];
  const scheduled = sides.some((s) => opening[s].some((p) => p.timed_items?.length));
  $('#version').textContent = '· ' + profiles[opening.profile] + (opening.kennen_block ? ' · 减伤实验' : '');
  const rows = state.cases;
  const manual = frozen || (evidence.node && !videoSource()) || scan.source === 'file' || (clip && !scan.report);
  main.innerHTML = `<div class="heading"><div><h1>实战对照</h1>
      <small>同步对照录像和首帧预测。文件仅在本机读取。</small></div>
    <div class="row gap8 wrap">${btn('observations', '实战样本', 'film', 'btn plain')}${btn('media', '打开本地文件', 'folder')}</div></div>
    <input id="media" type="file" accept="video/*,image/*" hidden data-change="media">
    <div id="round-studio"></div>
    <details id="manual-case" ${manual ? 'open' : ''}>
    <summary>${frozen?.replay ? '本次回放与实战对照' : '手动校对与更多工具'}</summary>
    <div class="row gap8 wrap manual-tools">${btn('localLabels', '识别记录', 'target', 'btn plain')}${btn('import', '导入记录', 'upload')}${btn('caseList', '记录库 ' + rows.length, 'folder')}</div>
    <div class="validation">
      <section class="panel recording">
        <div class="row spread gap8"><h3>${clip && (!evidence.node || evidence.name === clip.file) ? esc(frozen.label) : '对局素材'}</h3><div class="row gap8">
          ${evidence.node ? tool('releaseMedia', '移除素材', 'close') : ''}${btn('media', '选择素材', 'folder')}</div></div>
        <div id="media-host">${
          evidence.node
            ? ''
            : frozen
              ? `<button class="media-compact" ${act('media')}>${icon('film', 22)}<span>${clip ? '拖入或选择 <b>' + esc(clip.file) + '</b> 后可并排回放' : '拖入或选择录像、截图，核对实测数据'}</span></button>`
              : `<button class="media-empty" ${act('media')}>${icon('upload', 32)}<b>拖入录像或截图</b>
          <span>或点击选择本地文件</span></button>`
        }</div>
        <div id="marks"></div>
        <div id="measurements"></div>
        <div id="actual-result"></div>
      </section>
      <section class="panel record-form">
        <h3>1 · ${scheduled ? '含穿装的复盘' : '战前预测'}</h3>
        ${scheduled ? '<p class="review-note">已设定战斗中的装备变化。从录像事后补入的穿装信息不能用于衡量战前预测准确率。</p>' : ''}
        <div class="row gap12 form-header">
          <div><b>${esc(frozen?.label || state.name)}</b><small>${esc(describe(frozen?.request || state.request))}</small></div>
          ${frozen ? btn('thaw', '重新选取', 'replay', 'btn plain') : ''}
        </div>
        ${
          frozen
            ? frozen.replay
              ? `<div class="row spread preflight wrap"><span>单局模拟 · 种子 ${frozen.replay.seed}</span><b>${outcomes[frozen.replay.outcome]} · ${secs(frozen.replay.duration_ms)}</b></div>`
              : `<div class="row spread preflight"><span>${frozen.batch.runs} 局 · 我方模拟胜率</span><b>${pct(frozen.batch.board_win_rate)}</b></div>`
            : `<div class="row gap12 freeze-row">${runCount('actual-runs')}${btn('freeze', '固定当前阵容并推演', 'pin', 'btn primary')}</div>`
        }
        <h3>2 · 实测结果</h3>
        ${
          frozen
            ? `<div class="form-grid">
          <label>胜负<select id="truth" data-change="truth">${opt('', '请选择', evidence.outcome) + options(outcomes, evidence.outcome)}</select></label>
          <label>时长（秒）<input type="number" step="0.001" min="0.001" placeholder="选填" id="length" data-input="length" value="${esc(evidence.duration)}"></label>
        </div>
        <div class="row spread units-head"><h4>棋子记录 <span class="muted">可选</span></h4>
          ${btn('addObserved', '添加棋子', 'plus', 'text-link')}</div>
        <div id="observed"></div>
        <div id="hp-points"></div>
        <button class="btn primary full" ${act('evaluate')}>${icon('compare')}对比预测与实战</button>`
            : '<p class="hint">固定阵容后再填胜负，可选填时长、首攻目标、首次施法和有效伤害。结算结果不会参与预测。</p>'
        }
      </section>
    </div></details>`;
  if (evidence.node) $('#media-host').replaceChildren(evidence.node);
  renderRoundView();
  drawMarks();
  drawMeasurements();
  drawObservation();
  drawAssessment();
}
function drawMarks() {
  if (!$('#marks')) return;
  drawHealthPoints();
  const video = evidence.node?.tagName === 'VIDEO';
  $('#marks').innerHTML = `<div class="media-label hint">${esc(evidence.name)}</div>${
    video
      ? `<div class="row gap8 wrap">
    ${btn('mark', '标记开战', 'flag', 'btn', 'start')}${btn('mark', '标记结束', 'clock', 'btn', 'end', state.metrics ? '' : 'disabled')}
    <small>${evidence.start === null ? '可手动暂停定位' : '开战于 ' + secs(evidence.start)}</small></div>`
      : ''
  }`;
}
actions.media = () => $('#media').click();
function release() {
  resetScan();
  if (evidence.url) URL.revokeObjectURL(evidence.url);
  evidence.node?.pause?.();
  Object.assign(evidence, { node: null, url: null, name: '', start: null });
}
actions.releaseMedia = () => {
  release();
  renderActual();
};
changes.media = (el) => {
  const file = el.files[0];
  el.value = '';
  if (file) return selectLocalMedia(file);
};
async function selectLocalMedia(file) {
  if (scan.job) throw Error('请先停止扫描或等待结束');
  const auto = await task(async () => {
    const recording = state.metrics?.recording;
    const clip = recording && data.observations.clips[recording.clip];
    const match = clip?.file === file.name;
    await openLocalMedia(file, match ? clip : null);
    if (match) await locateObservation(recording, false);
    else if (videoSource() && !scan.report && evidence.node.duration >= 4) return evidence.node;
    else $('#media-host').scrollIntoView({ block: 'nearest' });
  });
  if (auto && auto === evidence.node) await scanVideo(0, Math.min(auto.duration, 3600), 2);
}
async function openLocalMedia(file, clip) {
  const candidate = await prepareLocalMedia(file, clip, mediaReady);
  const imported = scan.source === 'file' && file.name === scan.report?.file ? scan.report : null;
  if (modal.open) modal.close();
  release();
  if (imported) Object.assign(scan, { report: imported, source: 'file' });
  if (!clip && state.metrics && evidence.source)
    notify('已打开新素材。当前预测和实测记录仍保留，请核对是否为同一回合');
  Object.assign(evidence, candidate);
  await go('actual');
  if (clip && $('#manual-case')) $('#manual-case').open = true;
}
function offset() {
  const node = evidence.node;
  if (!node || node.tagName !== 'VIDEO' || node.readyState < 1) throw Error('请先载入录像');
  node.pause();
  return Math.round(node.currentTime * 1000);
}
actions.mark = (mode) => {
  const now = offset();
  if (mode === 'start') {
    evidence.start = now;
    drawMarks();
    drawAssessment();
    return;
  }
  if (evidence.start == null || now < evidence.start) throw Error('请先标记正确的开战位置');
  const elapsed = (now - evidence.start) / 1000;
  if (mode === 'end') {
    if (elapsed <= 0) throw Error('结束时间应晚于开战时间');
    $('#length').value = elapsed;
    evidence.duration = String(elapsed);
  } else {
    evidence.rows[+mode].cast = String(elapsed);
    drawObservation();
  }
  invalidateAssessment();
};
actions.freeze = () => {
  ensureReady();
  const runs = numberField('actual-runs', 1, data.max_runs, '模拟局数');
  return task(async () => {
    const request = clone(state.request);
    const batch = await api('sample', { request, runs });
    const start = evidence.start;
    clearEvidence();
    evidence.start = start;
    state.metrics = { request, batch, runs, label: state.name };
    renderActual();
  });
};
actions.thaw = () =>
  ask('重新选取战前阵容', '未保存的实测输入会清空，编辑器里的阵容会保留。', '继续', () => {
    state.metrics = null;
    clearEvidence();
    renderActual();
  });
function invalidateAssessment() {
  evidence.dirty = true;
  evidence.report = null;
  drawAssessment();
}
changes.truth = (el) => {
  evidence.outcome = el.value;
  invalidateAssessment();
};
inputs.length = (el) => {
  evidence.duration = el.value;
  invalidateAssessment();
};
function drawObservation() {
  if (!$('#observed')) return;
  const list = allUnits(state.metrics.batch.opening);
  $('#observed').innerHTML = evidence.rows
    .map((row, i) => {
      const m = list[row.actor];
      const choices = list.filter((u) => u.side !== m.side);
      return `<div class="observed-unit">
       <div class="row gap8">
         <select data-change="observedActor" aria-label="实测棋子 ${i + 1}" data-index="${i}">
          ${list.map((u) => opt(u.actor, actorLabel(u), row.actor)).join('')}</select>
         ${tool('dropObserved', '移除该行', 'close', i)}
       </div><div class="form-grid">
         <label>首攻目标<select data-change="observedTarget" data-index="${i}">${opt('', '未知', row.target) + choices.map((u) => opt(u.actor, memberLabel(u), row.target)).join('')}</select></label>
         <label>有效伤害<input id="damage-${i}" type="number" min="0" placeholder="含破盾" value="${esc(row.damage)}" data-input="observedValue" data-key="damage" data-index="${i}"></label>
         <label>首施（秒）<input id="cast-${i}" type="number" min="0" step="0.001" placeholder="选填" value="${esc(row.cast)}" data-input="observedValue" data-key="cast" data-index="${i}"></label>
         ${evidence.node?.tagName === 'VIDEO' ? btn('mark', '从录像取时', 'clock', 'btn plain', i) : ''}
       </div></div>`;
    })
    .join('');
}
actions.addObserved = () => {
  const next = allUnits(state.metrics.batch.opening).find(
    (m) => !evidence.rows.some((r) => r.actor === m.actor)
  );
  if (!next) throw Error('所有开局棋子都已添加');
  evidence.rows.push({ actor: next.actor, target: '', cast: '', damage: '' });
  drawObservation();
  invalidateAssessment();
};
actions.dropObserved = (v) => {
  evidence.rows.splice(+v, 1);
  drawObservation();
  invalidateAssessment();
};
changes.observedActor = (el) => {
  const i = +el.dataset.index;
  if (evidence.rows.some((r, j) => j !== i && r.actor === +el.value)) {
    drawObservation();
    throw Error('该棋子已有一条记录');
  }
  evidence.rows[i] = { actor: +el.value, target: '', cast: '', damage: '' };
  drawObservation();
  invalidateAssessment();
};
changes.observedTarget = (el) => {
  evidence.rows[+el.dataset.index].target = el.value;
  invalidateAssessment();
};
inputs.observedValue = (el) => {
  evidence.rows[+el.dataset.index][el.dataset.key] = el.value;
  invalidateAssessment();
};
function observed() {
  if (!evidence.outcome) throw Error('请选择实际战斗结果');
  const seconds = (key, label, min = 0) => {
    const t = numberField(key, min, 4294967, label, true, false);
    return t == null ? null : Math.round(t * 1000);
  };
  return {
    outcome: evidence.outcome,
    duration_ms: seconds('length', '时长', 0.001),
    ...(evidence.health.length ? { health: clone(evidence.health) } : {}),
    units: evidence.rows.map((r, i) => ({
      actor: r.actor,
      first_attack_target: r.target === '' ? null : +r.target,
      damage: numberField('damage-' + i, 0, 4294967295, '有效伤害', true),
      first_cast_ms: seconds('cast-' + i, '首次施法'),
    })),
  };
}
actions.evaluate = () =>
  task(async () => {
    const { request, runs } = state.metrics;
    evidence.report = await api('evaluate', { request, runs, actual: observed() });
    drawAssessment();
    $('#actual-result').scrollIntoView({ block: 'nearest' });
  });

function drawAssessment() {
  const host = $('#actual-result');
  if (!host) return;
  const result = evidence.report;
  if (!result) {
    host.innerHTML = '';
    return;
  }
  const { prediction: p, actual: a } = result;
  const members = allUnits(p.opening);
  const majority = p.outcome_order[countOutcome(p).findIndex((n) => n > p.runs / 2)];
  const metric = (label, expected, measured, diff) =>
    `<tr><td>${esc(label)}</td><td>${esc(expected)}</td><td>${esc(measured)}</td><td>${esc(diff)}</td></tr>`;
  const details = a.units
    .map((u, i) => {
      const m = members[u.actor],
        d = result.units[i],
        t = members[u.first_attack_target];
      const label = actorLabel(m);
      let rows = '';
      if (t) rows += metric(label + ' 首攻', pct(d.first_attack_target_probability), memberLabel(t), '—');
      if (u.first_cast_ms != null)
        rows += metric(
          label + ' 首施',
          secs(p.mean_first_cast_ms_by_actor[u.actor]),
          secs(u.first_cast_ms),
          deltaTime(d.first_cast_error_ms)
        );
      if (u.damage != null)
        rows += metric(
          label + ' 输出',
          fmt(p.mean_damage_by_actor[u.actor]),
          fmt(u.damage),
          sign(Math.round(d.damage_error)) + fmt(Math.round(d.damage_error) || 0)
        );
      return rows;
    })
    .join('');
  host.innerHTML = `<div class="row spread wrap gap8"><h3>对照结果</h3>
    <div class="row gap8">${btn('exportCase', '导出记录', 'download', 'text-link')}${btn('saveCase', '保存记录', 'save', 'btn soft')}</div></div>
    <div class="row gap8 wrap observed-actions">${btn('editFrozen', '载入编辑器', 'board')}${btn('replayFrozen', '首局回放', 'film')}
      ${linkedSource() ? btn('playLinked', '并排回放', 'compare', 'btn soft') : ''}</div>
    <div class="row spread observation-result outcome-facts">
      <div><small>实测胜负</small><b class="${a.outcome}">${outcomes[a.outcome]}</b></div>
      <div><small>模拟过半</small><b class="${majority || 'muted'}">${outcomes[majority] || '未过半'}</b></div>
      <div><small>实测结果概率</small><b>${pct(result.observed_outcome_probability)}</b></div>
      <div><small>Brier 分数</small><b>${result.brier.toFixed(3)}</b></div>
    </div>
    ${result.observed_outcome_probability === 0 ? '<p class="review-note">' + fmt(p.runs) + ' 次推演中没有出现实测结果。请核对阵容、版本、穿装时间和未记录的强化。</p>' : ''}
    ${
      details || a.duration_ms != null
        ? `<div class="table-scroll"><table><thead><tr><th>指标</th><th>模拟</th><th>实测</th><th>误差</th></tr></thead><tbody>
      ${a.duration_ms != null ? metric('战斗时长', secs(p.mean_duration_ms), secs(a.duration_ms), deltaTime(result.duration_error_ms)) : ''}${details}
    </tbody></table></div>`
        : ''
    }
    ${gearEvidence(state.metrics.recording, members)}
    ${healthReport(result)}
    <p class="hint">误差为模拟均值减实测值。首攻一栏是选中该目标的比例。Brier 分数衡量四种结果的概率误差，越低越好。单场分数不能代表预测准确率。</p>`;
}
function caseData() {
  return { request: state.metrics.request, runs: state.metrics.runs, actual: evidence.report.actual };
}
function importCase(payload, name, recording = null, retainTiming = false, replace = false) {
  if (evidence.dirty && !retainTiming && !replace) {
    return ask(
      '打开其他实战记录',
      '当前对照有未保存的实测输入。打开其他记录会替换这些内容。',
      '继续打开',
      () => importCase(payload, name, recording, false, true)
    );
  }
  return task(async () => {
    const report = await api('evaluate', payload);
    const timing = retainTiming
      ? { source: evidence.source, start: evidence.start, dirty: evidence.dirty }
      : null;
    const origin = retainTiming ? state.metrics?.recording : recording;
    clearEvidence();
    const a = report.actual,
      batch = report.prediction;
    state.metrics = {
      request: batch.opening.request,
      runs: batch.runs,
      batch,
      label: name,
      recording: origin,
    };
    Object.assign(evidence, {
      report,
      source: 'case',
      ...timing,
      health: clone(a.health || []),
      outcome: a.outcome,
      duration: a.duration_ms == null ? '' : String(a.duration_ms / 1000),
      rows: a.units.map((u) => ({
        actor: u.actor,
        target: u.first_attack_target ?? '',
        cast: u.first_cast_ms == null ? '' : String(u.first_cast_ms / 1000),
        damage: u.damage ?? '',
      })),
    });
    if (recording) {
      const file = data.observations.clips[recording.clip].file;
      if (evidence.name && evidence.name !== file) release();
      else if (scan.source === 'file' && scan.report?.file !== file) resetScan();
    }
    if (modal.open) modal.close();
    await go('actual');
    if (recording) await locateObservation(recording);
  });
}
actions.exportCase = () => download('实战对照-' + state.metrics.label, caseData());
actions.saveCase = () =>
  dialog(
    '保存实战对照',
    `<label class="stack">记录名称<input id="case-name" maxlength="60" autofocus value="${esc((evidence.source === 'case' ? '' : evidence.name.slice(0, 46)) || state.metrics.label)}"></label>
   <p class="hint">仅保存战前阵容、模拟设置和手动录入值。再次打开时使用当前程序重新计算。</p>`,
    btn('close', '取消') + btn('confirmCase', '保存', 'save', 'btn primary'),
    'narrow'
  );
actions.confirmCase = () => {
  const label = $('#case-name').value.trim();
  if (!label) throw Error('请输入记录名称');
  const entry = { name: label, payload: caseData(), time: new Date().toLocaleString('zh-CN') };
  state.cases.unshift(entry);
  modal.close();
  if (writeLocal('cases', state.cases)) {
    evidence.dirty = false;
    notify('对照记录已保存在本机');
  }
  renderActual();
};
actions.caseList = () => {
  const any = state.cases.length > 0;
  dialog(
    '实战记录库',
    `<div class="row spread gap8 wrap">${btn('observations', '实战样本', 'film', 'btn soft')}${btn('import', '导入记录', 'upload')}
      ${any ? '<label class="row gap8"><input type="checkbox" id="toggle-cases" data-change="allCases" checked>全选</label>' : ''}</div>
    <div class="saved-list">${
      state.cases
        .map(
          (entry, i) => `<div class="row saved-row">
      <input type="checkbox" name="sample-case" aria-label="选择 ${esc(entry.name)}" checked value="${i}" data-change="caseChoice">
      <button class="case-link" ${act('openCase', i)}><b>${esc(entry.name)}</b>
        <small>${outcomes[entry.payload.actual.outcome]} · ${entry.payload.runs} 局 · ${esc(entry.time)}</small></button>
      ${tool('downloadCase', '导出单条', 'download', i)}${tool('removeCase', '删除记录', 'trash', i)}
      </div>`
        )
        .join('') || empty('尚未保存对照记录')
    }</div>
      ${any ? '<p class="hint" id="case-count"></p>' : ''}`,
    any ? btn('downloadSet', '导出选中', 'download') + btn('testSet', '批量复测', 'play', 'btn primary') : ''
  );
  if (any) changes.caseChoice();
};
actions.openCase = (v) => importCase(state.cases[+v].payload, state.cases[+v].name);
actions.downloadCase = (v) => download('实战对照-' + state.cases[+v].name, state.cases[+v].payload);
actions.removeCase = (v) =>
  ask('删除记录', '将移除本机保存的这一条标注。', '删除', () => {
    state.cases.splice(+v, 1);
    writeLocal('cases', state.cases);
    renderActual();
    actions.caseList();
  });

function selectedCases() {
  return {
    cases: $$('input[name="sample-case"]:checked').map((node) => {
      const { name, payload } = state.cases[+node.value];
      return { name, payload };
    }),
  };
}
changes.allCases = (el) => {
  for (const input of $$('input[name="sample-case"]')) input.checked = el.checked;
  changes.caseChoice();
};
changes.caseChoice = () => {
  const { cases } = selectedCases(),
    n = cases.length;
  const runs = cases.reduce((sum, c) => sum + c.payload.runs, 0);
  const toggle = $('#toggle-cases');
  toggle.indeterminate = n > 0 && n < state.cases.length;
  toggle.checked = n === state.cases.length;
  $('#case-count').textContent =
    `已选 ${n} 条，共 ${fmt(runs)} 局。` +
    (runs > data.max_runs
      ? '请分组复测，或导出后使用 evaluate-set 命令。'
      : '每条记录沿用保存时的阵容、局数和种子。');
  $('[data-act="downloadSet"]').disabled = !n;
  $('[data-act="testSet"]').disabled = !n || runs > data.max_runs;
};
actions.downloadSet = () => download('实战记录集', selectedCases());
actions.testSet = () => runCaseSet(selectedCases());
function runCaseSet(input, fromArchive = false) {
  return task(async () => {
    const result = await api('evaluate-set', input);
    const { results, mean_brier, total_runs, comparison: c } = result;
    const metric = (name, m, format) =>
      `<tr><td>${name}</td><td>${m.mean == null ? '—' : format(m.mean)}</td><td>${m.count}</td></tr>`;
    const rows = results
      .map(
        (r, i) => `<tr>
      <td>${btn('openTested', r.name, '', 'text-link case-result', i)}</td>
      <td>${outcomes[r.majority] || '未过半'}</td><td>${outcomes[r.outcome]}</td><td>${pct(r.observed_outcome_probability)}</td>
      <td>${r.brier.toFixed(3)}</td><td>${deltaTime(r.duration_error_ms)}</td></tr>`
      )
      .join('');
    actions.exportSetResult = () => download('批量复测结果', result);
    actions.openTested = (v) =>
      fromArchive
        ? +v === data.observed_set.cases.length
          ? actions.openTimed()
          : actions.openObserved(v)
        : importCase(input.cases[+v].payload, results[+v].name);
    dialog(
      '批量复测',
      `<div class="row spread observation-result">
        <div><small>对照记录</small><b>${results.length} 条</b></div>
        <div><small>累计推演</small><b>${fmt(total_runs)} 局</b></div>
        <div><small>平均 Brier</small><b>${mean_brier.toFixed(3)}</b></div></div>
        <p>模拟过半的结果与实测相符 ${c.majority_correct} / ${c.matches} 场，另有 ${c.no_majority} 场没有结果过半。</p>
        <p class="hint">同组样本的平均 Brier　双方各半 ${c.even_brier.toFixed(3)} · 总猜我方 ${c.always_board_brier.toFixed(3)} · 总猜对方 ${c.always_opponent_brier.toFixed(3)}。越低越好。</p>
        <div class="table-scroll"><table>
          <thead><tr><th>统计项</th><th>结果</th><th>有效样本</th></tr></thead>
          <tbody>${metric('时长平均绝对误差', result.duration_mae_ms, secs)}
            ${metric('首施平均绝对误差', result.first_cast_mae_ms, secs)}
            ${metric('输出平均绝对误差', result.damage_mae, (n) => n.toFixed(1))}
            ${result.health_mae_pp ? metric('血量平均绝对误差 · 按读数', result.health_mae_pp, (n) => n.toFixed(2) + ' 个百分点') : ''}
            ${result.health_match_mae_pp ? metric('血量平均绝对误差 · 按回合', result.health_match_mae_pp, (n) => n.toFixed(2) + ' 个百分点') : ''}
            ${metric('实测首攻目标的平均模拟概率', result.first_attack_target_probability, pct)}</tbody></table></div>
        ${fromArchive ? '<p class="review-note">含 4 局开局推演与 1 局事后加入穿装时间的复盘。部分装备、强化和版本未知，不能据此估计实战预测准确率。</p>' : c.scheduled_matches ? `<p class="review-note">有 ${c.scheduled_matches} 局使用了中途穿装。请区分事后复盘和战前预测。</p>` : ''}
        <p class="hint">每场实战等权计算平均 Brier，越低越好。仅统计有数据且模型能给出对应数值的项目。</p>
        <div class="table-scroll"><table class="mobile-facts"><thead><tr><th>记录</th><th>模拟过半</th><th>实测胜负</th><th>实测结果概率</th><th>Brier</th><th>时长偏差</th></tr></thead>
          <tbody>${rows}</tbody></table></div>
        <p class="hint">点击记录名查看单场详情。复测不会覆盖已保存的记录。</p>`,
      (fromArchive ? btn('observations', '返回样本', 'film') : btn('caseList', '返回记录库', 'folder')) +
        btn('exportSetResult', '导出结果', 'download', 'btn primary'),
      'wide'
    );
  });
}
