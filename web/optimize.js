// The optimizer never mutates the draft. Replays retain the exact A/B inputs and seed.
const layouts = { source: null, result: null, selected: 0 };
function latestLayouts() {
  return layouts.result && JSON.stringify(layouts.source.request) === JSON.stringify(state.request);
}
actions.optimize = () => {
  ensureReady();
  const units = state.draft[0].members;
  const last = latestLayouts() ? layouts.result.settings : {};
  dialog(
    '站位优化',
    `<p>固定对手、星级、装备和战前选项。尝试移动或互换我方棋子，以胜率优先。</p>
  <div class="layout-inputs">
    <label class="stack">搜索范围<select id="layout-effort">
      ${options({ quick: '快速 · 单步 / 复测 48 局', balanced: '标准 · 两步 / 复测 128 局', deep: '深入 · 两步 / 复测 256 局' }, last.effort || 'balanced')}
    </select></label>
    <label class="stack">胜负相同时优先保护<select id="protect-actor">${opt('', '未指定', last.protect ?? '')}${units.map((m) => opt(m.actor, m.name + ' · ' + m.at, last.protect)).join('')}</select></label>
  </div>
  <label class="row gap8"><input type="checkbox" id="keep-rows" ${last.keep_rows ? 'checked' : ''}>棋子保留在原来的前两排或后两排</label>
  <h3>锁定位置</h3><div class="layout-locks">${units.map((m) => `<label class="row gap8"><input type="checkbox" name="locked" value="${m.actor}" ${last.locked?.includes(m.actor) ? 'checked' : ''}>${esc(m.name)} <small>${m.at}</small></label>`).join('')}</div>
  <p class="hint">搜索和复测用不同种子。只有首选在两轮都提高胜率，且复测通过配对检验时才会标为推荐。结果仅适用于这组对手与模型。</p>`,
    (latestLayouts() ? btn('showLayoutResults', '上次结果', 'compare') : '') +
      btn('searchLayouts', '开始搜索', 'magic', 'btn primary'),
    'wide'
  );
};
actions.searchLayouts = () =>
  task(async () => {
    const source = current();
    const protect = $('#protect-actor').value;
    const settings = {
      effort: $('#layout-effort').value,
      locked: $$('input[name=locked]:checked').map((e) => +e.value),
      keep_rows: $('#keep-rows').checked,
      protect: protect === '' ? null : +protect,
    };
    if (settings.locked.length === source.request.board.length) throw Error('请保留至少一名可移动的棋子');
    const button = $('[data-act=searchLayouts]');
    button.disabled = true;
    button.textContent = '正在搜索并复测…';
    try {
      const result = await api('optimize', { request: source.request, settings });
      if (player.context?.layout) state.report = null;
      Object.assign(layouts, { source, result, selected: 0 });
      if (modal.open) actions.showLayoutResults();
      else notify('已完成站位搜索，可在站位优化中查看');
    } finally {
      button.disabled = false;
      button.textContent = '开始搜索';
    }
  });
function layoutMap(proposal) {
  const changes = proposal.changes;
  const units = proposal.request.board;
  const title = changes.map((c) => c.name + ' ' + c.from + ' → ' + c.to).join('  ·  ');
  const grid = tiles
    .filter((t) => t.side === 'board')
    .map((t) => {
      const index = units.findIndex((u) => u.at === t.at);
      const actor = state.draft[0].members[index];
      const status = changes.some((c) => c.to === t.at)
        ? 'changed'
        : actor
          ? 'occupied'
          : changes.some((c) => c.from === t.at)
            ? 'vacated'
            : '';
      const label = actor?.name || t.at;
      return `<g transform="translate(${t.x} ${t.y})" class="${status}"><path d="M0 -42 36 -21 36 21 0 42 -36 21 -36 -21Z"/><text text-anchor="middle" y="5" font-size="${label.length > 4 ? 11 : 14}">${esc(label)}</text></g>`;
    })
    .join('');
  const own = tiles.filter((t) => t.side === 'board');
  const x = own.map((t) => t.x),
    y = own.map((t) => t.y);
  return `<svg class="layout-map" role="img" aria-label="${esc(title)}" viewBox="${Math.min(...x) - 41} ${Math.min(...y) - 45} ${Math.max(...x) - Math.min(...x) + 82} ${Math.max(...y) - Math.min(...y) + 90}">${grid}</svg><b>${esc(title)}</b>`;
}
function layoutStats() {
  const r = layouts.result,
    p = r.proposals[layouts.selected];
  const before = r.baseline_validation,
    after = p.validation;
  const delta = p.win_rate_delta * 100;
  const label = r.recommended === layouts.selected ? '推荐站位' : '候选 ' + (layouts.selected + 1);
  const actor = state.draft[0].members[r.settings.protect];
  return `<div class="layout-top"><div><small>${label} · 复测胜率</small>
    <div><strong>${pct(before.win_rate)} → ${pct(after.win_rate)}</strong> <b class="${delta < 0 ? 'negative' : 'positive'}">${sign(delta)}${delta.toFixed(1)} 个百分点</b></div></div>
    <div>${p.gained} 局转胜 · ${p.lost} 局失胜<br><small>配对检验 p ${p.paired_p < 0.001 ? '&lt; 0.001' : '= ' + p.paired_p.toFixed(3)}</small></div></div>
  <div class="layout-grid"><div class="layout-ranks"><small>按搜索胜率排序</small>
    ${r.proposals.map((c, i) => `<button ${act('selectLayout', i)} aria-pressed="${i === layouts.selected}"><b>${i === r.recommended ? '推荐' : '候选 ' + (i + 1)}</b><span>${pct(c.training.win_rate)}</span><small>复测 ${pct(c.validation.win_rate)}</small></button>`).join('')}</div>
  <div class="layout-plan">${layoutMap(p)}</div></div>
  <div class="row spread wrap gap8">
    <span>${actor ? esc(actor.name) + ' 存活率 ' + pct(before.protected_survival) + ' → ' + pct(after.protected_survival) : '平均存活 ' + before.mean_survivors.toFixed(1) + ' → ' + after.mean_survivors.toFixed(1) + ' 人'}</span>
    <div class="row gap8">
    ${p.first_gain_seed != null ? btn('layoutReplay', '看转胜局', 'film', 'btn soft', p.first_gain_seed) : ''}
    ${p.first_loss_seed != null ? btn('layoutReplay', '看失胜局', 'film', 'btn', p.first_loss_seed) : ''}
    ${p.first_gain_seed == null && p.first_loss_seed == null ? btn('layoutReplay', '同种子回放', 'film', 'btn', r.validation_seed) : ''}
    </div>
  </div>`;
}
actions.showLayoutResults = () => {
  if (!latestLayouts()) throw Error('当前阵容已变，请重新搜索');
  const r = layouts.result,
    b = r.budget;
  dialog(
    '站位复测',
    `<div id="layout-results">${layoutStats()}</div>
    <p class="hint">${r.recommended == null ? '首选未通过推荐条件，建议保留原站位。' : ''}搜索 ${fmt(r.unique_candidates)} 种合法站位，共 ${fmt(r.simulated)} 局。前 ${b.screen_runs} 个种子初筛，另用 ${b.shortlist_runs} 局排序。复测用种子 ${r.validation_seed}–${r.validation_seed + b.validation_runs - 1}，共 ${b.validation_runs} 对。</p>
    <p class="hint">应用后会将原阵容设为对比基准，覆盖已固定的基准。可在编辑页撤销站位。</p>`,
    btn('optimize', '重新设置', 'sliders') +
      btn('exportLayouts', '导出结果', 'download') +
      btn('applyLayout', '应用站位', 'board', 'btn primary'),
    'wide'
  );
};
actions.selectLayout = (value) => {
  if (player.context?.layout && layouts.selected !== +value) state.report = null;
  layouts.selected = +value;
  $('#layout-results').innerHTML = layoutStats();
  $('[data-act="selectLayout"][aria-pressed="true"]').focus({ preventScroll: true });
};
actions.exportLayouts = () => download('站位搜索-' + layouts.source.name, layouts.result);
actions.applyLayout = () =>
  task(async () => {
    if (!latestLayouts()) throw Error('当前阵容已变，请重新搜索');
    const p = layouts.result.proposals[layouts.selected];
    await commit(p.request, {
      name: (layouts.source.name.replace(/ · 调整\d+$/, '') + ' · 调整' + (layouts.selected + 1)).slice(
        0,
        40
      ),
      cell: idFor('board', p.changes[0].to),
    });
    state.baseline = clone(layouts.source);
    writeLocal('base', state.baseline);
    updateEditor();
    notify('已应用站位，原阵容已设为基准');
  });
actions.layoutReplay = (seed) => layoutReplay('before', +seed);
function layoutReplay(key, seed, cursor = null) {
  if (!latestLayouts()) throw Error('当前阵容已变，请重新搜索');
  const proposal = layouts.result.proposals[layouts.selected];
  const input = key === 'before' ? layouts.source.request : proposal.request;
  modal.close();
  return loadReplay(
    { ...input, seed },
    key === 'before' ? 'A · 原站位' : 'B · 候选 ' + (layouts.selected + 1),
    false,
    { layout: true, current: key, seed },
    cursor
  );
}
