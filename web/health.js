// Health-bar lengths are approximate readings. Human attribution is kept
// separate from the simulation and can be corrected at any time.
const hpText = (v) => v.toFixed(1) + '%';
const hpGap = (v) => sign(v) + v.toFixed(1);
function drawHealthPoints() {
  const host = $('#hp-points');
  if (!host || !state.metrics) return;
  const points = evidence.health,
    members = allUnits(state.metrics.batch.opening);
  host.innerHTML =
    `<div class="row spread units-head wrap gap8"><h4>血量观测 <span class="muted">${points.length || '可选'}</span></h4>
    <div class="row gap8 wrap">
    ${traceAvailable() ? btn('sampleTrace', '连续读血条', 'clock', 'text-link') : ''}
    ${btn('observeHealth', evidence.node ? '读取当前血条' : '添加观测', 'plus', 'text-link')}</div></div>` +
    (points.length
      ? `<details class="hp-list"><summary>校对观测点</summary>${points
          .map(
            (p, i) => `
        <div class="row spread gap8">
        ${btn('editHealth', actorLabel(members[p.actor]) + ' · ' + p.at_ms / 1000 + ' s · ' + hpText(p.percent), 'pencil', 'text-link', i)}
        ${tool('dropHealth', '移除第 ' + (i + 1) + ' 条血量观测', 'trash', i)}
        </div>`
          )
          .join('')}</details>`
      : '');
}
function healthForm(index = -1) {
  const members = allUnits(state.metrics.batch.opening);
  const saved = evidence.health[index];
  const node = !saved && evidence.node;
  const t = node && videoSource() ? offset() : 0;
  let frame = null;
  if (node && (node.readyState >= 2 || node.naturalWidth)) {
    frame = Vision.analyze(decoder(node)(), t);
  }
  const bars = frame?.bars || [];
  const source = frame && measurementSource(t, true);
  const mismatch = source && evidence.source && evidence.source !== source;
  const relative =
    node && videoSource() && evidence.start != null && t >= evidence.start ? (t - evidence.start) / 1000 : '';
  const end = (data.max_ticks * data.tick_ms) / 1000;
  dialog(
    saved ? '校对血量观测' : '添加血量观测',
    `
    ${frame ? '<div id="review-media"></div>' : ''}
    ${mismatch ? '<p class="review-note">已记录的观测来自其他素材或已导入的案例。请确认是同一场，再将血量加入现有记录。</p>' : ''}
    ${
      bars.length
        ? `<label class="stack">画面血条<select data-change="healthBar" id="hp-ref">
      ${opt('', '点击上图编号，或直接填写', '')}
      ${bars.map((b, i) => opt(i, i + 1 + ' · ' + team[b.side] + ' ' + b.star + ' 星 · ' + hpText(b.fill * 100), '')).join('')}</select></label>`
        : ''
    }
    <label class="stack">对应棋子<select id="hp-actor">${opt('', '请按画面确认', saved?.actor ?? '')}
      ${members.map((m) => opt(m.actor, actorLabel(m), saved?.actor ?? '')).join('')}</select></label>
    <div class="form-grid hp-form">
      <label>开战后秒数<input id="hp-time" type="number" step="0.001" min="0" max="${end}" value="${saved ? saved.at_ms / 1000 : relative}"></label>
      <label>剩余血量 %<input id="hp-amount" type="number" step="0.1" min="0" max="100" value="${saved?.percent ?? ''}"></label></div>
      <p class="hint">血条长度受遮挡、护盾和压缩影响。核对棋子与计时起点，剩余血量按当前生命上限计算。无法确认时跳过该点。</p>`,
    btn('close', '取消') + btn('acceptHealth', saved ? '保存修改' : '加入观测', 'check', 'btn primary')
  );
  if (frame) showCapturePreview({ ...frame, still: true }, t, bars, 'selectHpBar');
  actions.selectHpBar = (v) => {
    if (v === '') return;
    const bar = bars[+v];
    $('#hp-ref').value = v;
    $('#hp-amount').value = (100 * bar.fill).toFixed(1);
    const candidates = members.filter((m) => m.side === bar.side && m.star === bar.star);
    $('#hp-actor').value = candidates.length === 1 ? candidates[0].actor : '';
    $$('.detect-id', modal).forEach((b) => b.classList.toggle('hp-selected', b.dataset.value === v));
  };
  actions.acceptHealth = () => {
    if ($('#hp-actor').value === '') throw Error('请选择这条血量对应的棋子');
    const actor = +$('#hp-actor').value,
      at_ms = Math.round(1000 * numberField('hp-time', 0, end, '观测秒数', false, false));
    const percent = numberField('hp-amount', 0, 100, '血量比例', false, false);
    if (evidence.duration && at_ms > Math.round(Number(evidence.duration) * 1000))
      throw Error('观测时间不能晚于实战结束');
    const sameTick = (p) => Math.round(p.at_ms / data.tick_ms) === Math.round(at_ms / data.tick_ms);
    if (evidence.health.some((p, i) => i !== index && p.actor === actor && sameTick(p)))
      throw Error('这一帧已有该棋子的读数，请编辑现有记录');
    evidence.health[index < 0 ? evidence.health.length : index] = { actor, at_ms, percent };
    if (source && !evidence.source) evidence.source = source;
    evidence.health.sort((a, b) => a.actor - b.actor || a.at_ms - b.at_ms);
    modal.close();
    invalidateAssessment();
    drawHealthPoints();
  };
}
changes.healthBar = (el) => actions.selectHpBar(el.value);
actions.observeHealth = () => healthForm();
actions.editHealth = (v) => healthForm(+v);
actions.dropHealth = (v) => {
  evidence.health.splice(+v, 1);
  drawHealthPoints();
  if ($('#hp-points details')) $('#hp-points details').open = true;
  invalidateAssessment();
};

function healthChart(points, label) {
  const linked = videoSource() && evidence.start != null;
  const end = Math.max(1000, points.at(-1).at_ms);
  const x = (ms) => 44 + (ms / end) * 506,
    y = (v) => 162 - 1.46 * v;
  const line = (key, list = points) => list.map((p) => x(p.at_ms) + ',' + y(p[key])).join(' ');
  const peak = points.reduce((a, b) => (Math.abs(a.error_pp) > Math.abs(b.error_pp) ? a : b));
  const ticks = [0, 0.25, 0.5, 0.75, 1];
  const title = label + ' · 实测和推演剩余血量';
  return `<section class="hp-chart"><div class="row spread gap8 wrap"><b>${esc(label)}</b>
  <small>最大偏差 · ${peak.at_ms / 1000} s　${hpGap(peak.error_pp)} 个百分点</small></div>
  <svg viewBox="0 0 580 193" role="img" aria-label="${esc(title)}">
    ${ticks
      .map(
        (v) => `<line x1="44" x2="550" y1="${y(v * 100)}" y2="${y(v * 100)}" stroke="var(--line)"/>
    <text x="36" y="${y(v * 100) + 4}" text-anchor="end">${100 * v}%</text>
    <text x="${x(v * end)}" y="183" text-anchor="middle">${+((v * end) / 1000).toFixed(2)} s</text>`
      )
      .join('')}
    <polygon fill="#cae6d8" points="${line('min_pct')} ${line('max_pct', [...points].reverse())}"/>
    <polyline stroke="var(--teal)" stroke-width="2.6" fill="none" points="${line('mean_pct')}"/>
    <polyline stroke="var(--red)" stroke-width="2" stroke-dasharray="5 4" fill="none" points="${line('observed_pct')}"/>
    ${points
      .map(
        (p) => `<circle fill="var(--teal)" cx="${x(p.at_ms)}" cy="${y(p.mean_pct)}" r="2.5"/>
      <circle fill="var(--red)" cx="${x(p.at_ms)}" cy="${y(p.observed_pct)}" r="3.3" ${linked ? act('seekHealth', p.at_ms) : ''}><title>${p.at_ms / 1000} s　估读 ${hpText(p.observed_pct)}　模拟 ${hpText(p.mean_pct)}</title></circle>`
      )
      .join('')}
  </svg>
  <div class="row gap12"><b class="opponent">● 录像估读</b><b class="board">━ 模拟均值</b><small>浅绿为模拟范围</small></div>
  ${linked ? '<p class="hint">点击录像估读点或下方秒数可回看该帧。</p>' : ''}
  <details><summary>查看 ${points.length} 条血量读数</summary>
  <div class="table-scroll"><table><thead><tr><th>秒</th><th>估读</th><th>模拟均值</th><th>偏差（百分点）</th><th>已提前结束</th></tr></thead>
  <tbody>${points
    .map(
      (
        p
      ) => `<tr><td>${linked ? btn('seekHealth', p.at_ms / 1000 + ' s', 'film', 'text-link', p.at_ms) : p.at_ms / 1000}</td><td>${hpText(p.observed_pct)}</td><td>${hpText(p.mean_pct)}</td>
    <td>${hpGap(p.error_pp)}</td><td>${p.ended_before} 局</td></tr>`
    )
    .join('')}</tbody></table></div></details>
  </section>`;
}
actions.seekHealth = async (v) => {
  if (!videoSource() || evidence.start == null) throw Error('请先标记开战时间');
  const node = evidence.node;
  const t = evidence.start + Number(v);
  if (t > node.duration * 1000) throw Error('该读数超出视频范围，请检查开战时间');
  await seekRecording(node, t);
  if (node !== evidence.node) return;
  $('#media-host').scrollIntoView({ block: 'center' });
  notify('已定位到开战后 ' + secs(+v) + ' · 片段 ' + atTime(t));
};
function healthReport(result) {
  const roster = allUnits(result.prediction.opening);
  const models = result.prediction.opening.request.profile === 'jcc-19.4' && roster.some((m) => m.key === 4);
  const points = new Map();
  for (const p of result.health || []) {
    if (!points.has(p.actor)) points.set(p.actor, []);
    points.get(p.actor).push(p);
  }
  const plots = [...points].map(([actor, list]) => healthChart(list, actorLabel(roster[actor]))).join('');
  return (
    (plots
      ? `<h3>血量变化</h3>${plots}<p class="hint">以最近的模拟帧为准，提前结束的对局沿用终局生命。估读不含护盾，图中连线只连接已核对的观测时点。</p>`
      : '') + (models ? btn('testKennen', '对照减伤假设', 'compare', 'btn soft') : '')
  );
}

actions.testKennen = () =>
  task(async () => {
    const base = caseData();
    const roster = allUnits(evidence.report.prediction.opening);
    const seraphine = roster.some(
      (m) => m.key === 31 && roster.some((k) => k.key === 4 && k.side !== m.side)
    );
    const models = [
      ['默认规则', false, false],
      ['按分星说明', true, false],
    ];
    if (seraphine) models.push(['连续音符只挡一次', false, true], ['两项都开启', true, true]);
    const runs = Math.min(base.runs, Math.floor(data.max_runs / models.length));
    const cases = models.map(([name, use_star_tooltip, share_seraphine_channel]) => {
      const request = clone(base.request);
      if (use_star_tooltip || share_seraphine_channel)
        request.kennen_block = { use_star_tooltip, share_seraphine_channel };
      else delete request.kennen_block;
      return { name, payload: { request, runs, actual: base.actual } };
    });
    const report = await api('evaluate-set', { cases });
    const mae = (values) =>
      values.length ? (values.reduce((s, v) => s + Math.abs(v), 0) / values.length).toFixed(1) : '—';
    const rows = report.results
      .map(
        (r, i) => `<tr><td>${btn('openBlock', r.name, '', 'text-link case-result', i)}</td>
      <td>${pct(r.board_win_rate)}</td><td>${deltaTime(r.duration_error_ms)}</td>
      <td>${mae(r.units.map((u) => u.damage_error).filter((v) => v != null))}</td>
      <td>${mae((r.health ?? []).map((p) => p.error_pp))}</td></tr>`
      )
      .join('');
    actions.openBlock = (v) => importCase(cases[+v].payload, '减伤对照 · ' + cases[+v].name, null, true);
    actions.downloadBlock = () => download('减伤假设对照', { cases });
    dialog(
      '凯南减伤假设对照',
      `<p class="hint">实战为${outcomes[base.actual.outcome]}。每行用相同的 ${runs} 个种子，保持站位和穿装不变。点击规则可打开单独的对照结果。</p>
    <div class="table-scroll"><table class="mobile-facts"><thead><tr><th>规则</th><th>我方模拟胜率</th><th>时长偏差</th><th>输出误差</th><th>血量误差</th></tr></thead>
    <tbody>${rows}</tbody></table></div>
    <p class="hint">输出和血量为平均绝对误差，分别按伤害值和百分点统计。分星说明去掉二、三星的固定 7 点减伤。${seraphine ? '连续音符按同一施法者同次施法的连续命中合并减伤。' : ''}</p>
    <p class="review-note">这几行复用了同一场观测，不能当作多场实战。多个假设都可能缩小误差，工具不会自动更改默认机制。</p>`,
      btn('close', '返回') + btn('downloadBlock', '导出对照组', 'download', 'btn primary'),
      'wide'
    );
  });
