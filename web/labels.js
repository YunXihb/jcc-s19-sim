// Local visual memory is optional and independent from saved lineups. Never
// use the simulated damage ranking, outcome or user-entered totals as features.
function localFeatures() {
  const saved = readLocal('recognition', null);
  const list = (type, lookup) =>
    (Array.isArray(saved?.[type]) ? saved[type] : [])
      .filter(
        (l) =>
          lookup.has(l?.id) &&
          Array.isArray(l.key) &&
          l.key.length === 40 &&
          l.key.every((n) => Number.isFinite(n) && n >= 0 && n <= 100)
      )
      .slice(-300);
  return { unit: list('unit', heroes), gear: list('gear', items), score: list('score', heroes) };
}
function saveFeature(model, type, id, key) {
  if (!key || !id) return;
  model[type] = model[type].filter((e) => JSON.stringify(e.key) !== JSON.stringify(key));
  model[type].push({ id, key });
  model[type] = model[type].slice(-300);
}
function memoryCheck(show) {
  return show
    ? `<label class="row gap8 feature-opt"><input id="remember-read" type="checkbox">记住本次校对的颜色特征，仅存本机</label>`
    : '';
}
actions.localLabels = () => {
  const saved = localFeatures();
  const size = Object.values(saved).reduce((n, l) => n + l.length, 0);
  dialog(
    '本机识别记录',
    `<p>校对时勾选「记住本次校对」，下次遇到外观相似的棋子、装备或结算头像，会在确认前提示。场景光效、遮挡和不同皮肤会影响匹配，仍需检查。</p>
    <p>本机已有 ${saved.unit.length} 条棋子、${saved.gear.length} 条装备、${saved.score.length} 条结算头像特征。每类最多保存 300 条，只记录编号与颜色分布。导出的测量文件不包含这些特征。</p>`,
    (size ? btn('clearLabels', '清空识别记录', 'trash') : '') + btn('close', '知道了', 'check', 'btn primary')
  );
};
actions.clearLabels = () =>
  ask('清空识别记录', '本机记住的外观特征将被删除。已保存的阵容和实战对照会保留。', '清空', () => {
    writeLocal('recognition', null);
    notify('已清空本机识别记录');
  });
function detectedPoint(bar, source, model) {
  const itemsFound = (bar.keys?.gear || []).map((key) => Vision.identity(key, model.gear, 0.205)?.id ?? null);
  const candidate = Vision.identity(bar.keys?.unit, model.unit, 0.23);
  const ranked = Vision.suggest(bar, data.catalog.heroes, data.stats[state.request.profile], source.stage);
  const match =
    candidate && (!ranked.length || ranked.some((r) => r.id === candidate.id)) ? candidate.id : null;
  const suggestion = match || itemsFound.some(Boolean) ? '外观与本机记录接近，已预填，请核对' : '';
  return { ...bar, items: itemsFound, hero: match, suggestion };
}
function hintLine(p, i) {
  if (!p.hp_estimate) return '<small class="hint">无法估算血条刻度，请手动选择</small>';
  const ranked = Vision.suggest(
    p,
    data.catalog.heroes,
    data.stats[state.request.profile],
    scan.selected.stage
  );
  const measure =
    '约 ' + p.hp_estimate + ' 生命' + (p.mana_fill == null ? '' : ' · 蓝条 ' + pct(p.mana_fill));
  return `<div class="row wrap gap8 detect-hints"><small>${esc(measure)}</small>
    ${ranked
      .slice(0, 3)
      .map((r) => btn('useCandidate', heroes.get(r.id).name, '', 'text-link', i + '-' + r.id))
      .join('')}</div>`;
}
actions.useCandidate = (value) => {
  const [i, id] = value.split('-').map(Number);
  const p = scan.points[i];
  p.hero = id;
  $('select[data-key=hero]', $('#detection-' + i)).value = id;
};
function learnOpening() {
  if (!$('#remember-read')?.checked) return;
  const model = localFeatures();
  for (const p of scan.points) {
    saveFeature(model, 'unit', p.hero, p.keys?.unit);
    p.items.forEach((id, i) => saveFeature(model, 'gear', id, p.keys?.gear?.[i]));
  }
  writeLocal('recognition', model);
}
function learnScores(r) {
  if (!$('#remember-read')?.checked) return;
  const model = localFeatures(),
    members = allUnits(state.metrics.batch.opening);
  for (const [i, key] of (r.score_keys || []).entries()) {
    const actor = $('#assign-' + i).value;
    if (actor !== '') saveFeature(model, 'score', members[+actor]?.id, key);
  }
  writeLocal('recognition', model);
}
function matchScores(r, members) {
  const model = localFeatures();
  const matched = (r.score_keys || []).map((key) => {
    const id = Vision.identity(key, model.score, 0.22)?.id;
    const choices = members.filter((m) => m.id === id);
    return choices.length === 1 ? choices[0].actor : null;
  });
  return matched.map((id) => (matched.filter((x) => x === id).length === 1 ? id : null));
}
